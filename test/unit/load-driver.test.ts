import { describe, expect, it } from 'vitest';
import { loadBetterSqlite3 } from '../../src/defaults/connection/loadDriver.js';
import { MissingPeerDependencyError } from '../../src/errors/index.js';

function nodeError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

describe('loadBetterSqlite3 (TRG-T2-019)', () => {
  it('returns the module the resolver provides', () => {
    const fake = function Database(): void {};
    const loaded = loadBetterSqlite3((id) => {
      expect(id).toBe('better-sqlite3');
      return fake;
    });
    expect(loaded).toBe(fake);
  });

  it.each(['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND'])(
    'maps %s for better-sqlite3 to MissingPeerDependencyError with an install hint',
    (code) => {
      const resolver = (): never => {
        throw nodeError(code, "Cannot find module 'better-sqlite3'");
      };
      let thrown: unknown;
      try {
        loadBetterSqlite3(resolver);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(MissingPeerDependencyError);
      const err = thrown as MissingPeerDependencyError;
      expect(err.packageName).toBe('better-sqlite3');
      expect(err.installCommand).toBe('npm install better-sqlite3');
      expect(err.message).toContain('pass the open handle');
    },
  );

  it('does not mask a missing transitive module as a missing peer', () => {
    const cause = nodeError('MODULE_NOT_FOUND', "Cannot find module 'bindings'");
    expect(() =>
      loadBetterSqlite3(() => {
        throw cause;
      }),
    ).toThrow(cause);
  });

  it('does not mask a native-binding failure as a missing peer', () => {
    const cause = new Error('Could not locate the bindings file for better-sqlite3');
    expect(() =>
      loadBetterSqlite3(() => {
        throw cause;
      }),
    ).toThrow(cause);
  });

  it('rethrows non-Error throwables unchanged', () => {
    expect(() =>
      loadBetterSqlite3(() => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw 'boom';
      }),
    ).toThrow('boom');
  });
});
