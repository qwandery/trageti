import type { ColumnFilter, ExistsInFilter, FilterScalar, RetrievalQuery } from '../domain/types.js';
import { ErrorCode, RetrievalInputError } from '../errors/index.js';
import { quoteIdent } from '../internal/sql-ident.js';

/**
 * Host-declared schema that retrieval filters may reference. Built by the
 * store from `schemaExtensions`; retrieval never filters on a column or table
 * the host did not declare.
 */
export interface ExtensionFilterSchema {
  /** Declared `ColumnExtension` column names on `trageti_assertions`. */
  assertionColumns: ReadonlySet<string>;
  /** Declared `TableExtension`s that name an `assertionIdColumn`. */
  tables: ReadonlyMap<string, FilterableExtensionTable>;
}

export interface FilterableExtensionTable {
  assertionIdColumn: string;
  /** Present when the table declares one; the EXISTS is then namespace-scoped. */
  namespaceColumn?: string;
  /** Every column of the table, as reported by SQLite at init. */
  columns: ReadonlySet<string>;
}

/** SQL fragments over alias `a` (trageti_assertions), with bound parameters. */
export interface CompiledExtensionFilters {
  conditions: string[];
  params: unknown[];
  /** Value-free descriptions, for `explain()`. */
  descriptions: string[];
}

export const EMPTY_FILTER_SCHEMA: ExtensionFilterSchema = { assertionColumns: new Set(), tables: new Map() };

/** Upper bound on an `in` list, so one query cannot exhaust SQLite's parameter limit. */
export const MAX_FILTER_IN_VALUES = 500;

const RANGE_OPERATORS = { gt: '>', gte: '>=', lt: '<', lte: '<=' } as const;
type RangeOperator = keyof typeof RANGE_OPERATORS;

function invalid(message: string): RetrievalInputError {
  // Messages name columns, tables and operators only. Filter values can be
  // sensitive (for example a patient identifier) and are never echoed.
  return new RetrievalInputError(ErrorCode.RETRIEVAL_INVALID_FILTER, message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFilterScalar(value: unknown): value is FilterScalar {
  if (value === null) return true;
  if (typeof value === 'number') return Number.isFinite(value);
  return typeof value === 'string' || typeof value === 'boolean';
}

/** SQLite has no boolean type; better-sqlite3 refuses to bind one. */
function bindable(value: Exclude<FilterScalar, null>): string | number {
  return typeof value === 'boolean' ? (value ? 1 : 0) : value;
}

function compileEquality(column: string, value: FilterScalar, out: { conditions: string[]; params: unknown[] }): void {
  if (value === null) {
    out.conditions.push(`${column} IS NULL`);
  } else {
    out.conditions.push(`${column} = ?`);
    out.params.push(bindable(value));
  }
}

function compileColumnFilter(
  name: string,
  filter: ColumnFilter,
  out: { conditions: string[]; params: unknown[]; descriptions: string[] },
): void {
  const column = `a.${quoteIdent(name)}`;
  if (isFilterScalar(filter)) {
    compileEquality(column, filter, out);
    out.descriptions.push(filter === null ? `where: ${name} IS NULL` : `where: ${name} = ?`);
    return;
  }
  if (!isPlainObject(filter)) {
    throw invalid(`where.${name} must be a scalar, an { in: [...] } list or a range ({ gt, gte, lt, lte })`);
  }
  const keys = Object.keys(filter);
  if (keys.length === 0) throw invalid(`where.${name} is an empty filter`);

  if ('in' in filter) {
    if (keys.length !== 1) throw invalid(`where.${name}: "in" cannot be combined with other operators`);
    const values: unknown = filter.in;
    if (!Array.isArray(values) || values.length === 0) {
      throw invalid(`where.${name}.in must be a non-empty array`);
    }
    if (values.length > MAX_FILTER_IN_VALUES) {
      throw invalid(
        `where.${name}.in accepts at most ${String(MAX_FILTER_IN_VALUES)} values, got ${String(values.length)}`,
      );
    }
    const scalars: FilterScalar[] = [];
    for (const value of values) {
      if (!isFilterScalar(value)) {
        throw invalid(`where.${name}.in values must be strings, finite numbers, booleans or null`);
      }
      scalars.push(value);
    }
    // `x IN (NULL)` never matches in SQL, so null is compiled separately.
    const nonNull = scalars.filter((value): value is Exclude<FilterScalar, null> => value !== null);
    const parts: string[] = [];
    if (nonNull.length > 0) {
      parts.push(`${column} IN (${nonNull.map(() => '?').join(',')})`);
      out.params.push(...nonNull.map(bindable));
    }
    if (nonNull.length !== scalars.length) parts.push(`${column} IS NULL`);
    out.conditions.push(parts.length === 1 ? (parts[0] as string) : `(${parts.join(' OR ')})`);
    out.descriptions.push(`where: ${name} IN (${String(scalars.length)} values)`);
    return;
  }

  const range: Record<string, unknown> = filter;
  for (const key of keys) {
    if (!(key in RANGE_OPERATORS)) {
      throw invalid(`where.${name}: unknown operator "${key}" (expected in, gt, gte, lt or lte)`);
    }
    const bound = range[key];
    if (typeof bound !== 'number' || !Number.isFinite(bound)) {
      throw invalid(`where.${name}.${key} must be a finite number`);
    }
    const operator = RANGE_OPERATORS[key as RangeOperator];
    out.conditions.push(`${column} ${operator} ?`);
    out.params.push(bound);
    out.descriptions.push(`where: ${name} ${operator} ?`);
  }
}

function compileExistsIn(
  index: number,
  filter: ExistsInFilter,
  schema: ExtensionFilterSchema,
  out: { conditions: string[]; params: unknown[]; descriptions: string[] },
): void {
  if (!isPlainObject(filter) || typeof filter.table !== 'string') {
    throw invalid(`existsIn[${String(index)}] must be an object with a "table" name`);
  }
  const table = schema.tables.get(filter.table);
  if (!table) {
    throw invalid(
      `existsIn[${String(index)}].table "${filter.table}" is not a declared extension table with an assertionIdColumn`,
    );
  }
  const alias = `x${String(index)}`;
  const inner = { conditions: [`${alias}.${quoteIdent(table.assertionIdColumn)} = a.id`], params: [] as unknown[] };
  // A table that records its namespace is matched on it too, so a row filed
  // under another namespace can never satisfy the predicate.
  if (table.namespaceColumn) inner.conditions.push(`${alias}.${quoteIdent(table.namespaceColumn)} = a.namespace`);

  const equals: unknown = filter.equals ?? {};
  if (!isPlainObject(equals)) throw invalid(`existsIn[${String(index)}].equals must be an object`);
  const columns = Object.keys(equals);
  for (const name of columns) {
    if (!table.columns.has(name)) {
      throw invalid(`existsIn[${String(index)}].equals: "${name}" is not a column of "${filter.table}"`);
    }
    const value = equals[name];
    if (!isFilterScalar(value)) {
      throw invalid(`existsIn[${String(index)}].equals.${name} must be a string, finite number, boolean or null`);
    }
    compileEquality(`${alias}.${quoteIdent(name)}`, value, inner);
  }
  out.conditions.push(
    `EXISTS (SELECT 1 FROM ${quoteIdent(filter.table)} ${alias} WHERE ${inner.conditions.join(' AND ')})`,
  );
  out.params.push(...inner.params);
  out.descriptions.push(
    columns.length > 0
      ? `existsIn: ${filter.table} (${columns.join(', ')})`
      : `existsIn: ${filter.table} (any row for the assertion)`,
  );
}

/**
 * Validate and compile `RetrievalQuery.where` and `RetrievalQuery.existsIn`.
 *
 * Every identifier comes from the host-declared schema and is quoted; every
 * value is a bound parameter. Nothing from the query is interpolated into SQL.
 * Throws `RETRIEVAL_INVALID_FILTER` for an undeclared column or table, an
 * unknown operator or an unsupported value.
 */
export function compileExtensionFilters(
  query: Pick<RetrievalQuery, 'where' | 'existsIn'>,
  schema: ExtensionFilterSchema,
): CompiledExtensionFilters {
  const out: CompiledExtensionFilters = { conditions: [], params: [], descriptions: [] };

  if (query.where !== undefined) {
    const where: unknown = query.where;
    if (!isPlainObject(where)) throw invalid('where must be an object keyed by extension column name');
    for (const name of Object.keys(where)) {
      if (!schema.assertionColumns.has(name)) {
        throw invalid(`where: "${name}" is not a declared extension column on trageti_assertions`);
      }
      compileColumnFilter(name, where[name] as ColumnFilter, out);
    }
  }

  if (query.existsIn !== undefined) {
    const existsIn: unknown = query.existsIn;
    if (!Array.isArray(existsIn)) throw invalid('existsIn must be an array');
    existsIn.forEach((filter, index) => {
      compileExistsIn(index, filter as ExistsInFilter, schema, out);
    });
  }

  return out;
}
