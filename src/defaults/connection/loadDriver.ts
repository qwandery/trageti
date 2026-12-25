import { createRequire } from 'node:module';
import type BetterSqlite3 from 'better-sqlite3';
import { MissingPeerDependencyError } from '../../errors/index.js';

const defaultRequire = createRequire(import.meta.url);

type DatabaseConstructor = typeof BetterSqlite3;
type RequireFn = (id: string) => unknown;

function isModuleNotFound(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const { code, message } = err as { code?: unknown; message?: unknown };
  // Only a missing top-level `better-sqlite3` counts. A missing transitive module
  // or a native-binding failure is a different fault and must stay visible.
  return (
    (code === 'MODULE_NOT_FOUND' || code === 'ERR_MODULE_NOT_FOUND') &&
    typeof message === 'string' &&
    /['"]better-sqlite3['"]/.test(message)
  );
}

/**
 * Loads the `better-sqlite3` binding on demand. It is needed only when trageti
 * itself must open a database file; a host that passes an open handle never
 * triggers this, so a host may ship only a drop-in fork under another name.
 *
 * @throws MissingPeerDependencyError when `better-sqlite3` cannot be resolved.
 */
export function loadBetterSqlite3(requireFn: RequireFn = defaultRequire): DatabaseConstructor {
  try {
    return requireFn('better-sqlite3') as DatabaseConstructor;
  } catch (err) {
    if (isModuleNotFound(err)) {
      throw new MissingPeerDependencyError(
        'better-sqlite3',
        'npm install better-sqlite3',
        'open the database with your own driver (for example an npm alias of a drop-in fork) and pass the open handle',
      );
    }
    throw err;
  }
}
