import type { Database } from 'better-sqlite3';

/**
 * Run `fn` as one write transaction on `db`.
 *
 * Outside a transaction this is `BEGIN IMMEDIATE`: the write lock is taken
 * before anything is read, so a check and the write that depends on it cannot
 * be separated by another connection's write, and the transaction cannot fail
 * with `SQLITE_BUSY` on a read-to-write upgrade.
 *
 * Inside a transaction that is already open on this connection (the host's,
 * or an enclosing trageti mutation) it nests as a savepoint.
 */
export function runImmediate<T>(db: Database, fn: () => T): T {
  const tx = db.transaction(fn);
  return db.inTransaction ? tx() : tx.immediate();
}
