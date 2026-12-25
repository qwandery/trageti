import { afterEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { cipherDatabaseConstructor, openTestDb, selectedTestDriver } from '../helpers/openTestDb.js';

const original = process.env['TRAGETI_TEST_DRIVER'];
afterEach(() => {
  if (original === undefined) delete process.env['TRAGETI_TEST_DRIVER'];
  else process.env['TRAGETI_TEST_DRIVER'] = original;
});

describe('openTestDb driver switch (TRG-T2-021)', () => {
  it('rejects an unknown driver name instead of silently using the default', () => {
    process.env['TRAGETI_TEST_DRIVER'] = 'nonsense';
    expect(() => selectedTestDriver()).toThrow(/Unknown TRAGETI_TEST_DRIVER/);
  });

  it('removes the temporary keyed file when the handle is closed', () => {
    if (selectedTestDriver() !== 'sqlcipher') return;
    const db = openTestDb();
    const file = db.name;
    expect(existsSync(file)).toBe(true);
    db.close();
    expect(existsSync(file)).toBe(false);
  });

  it('opens a database that has the selected driver and sqlite-vec loaded', () => {
    const db = openTestDb();
    try {
      const vec = db.prepare('select vec_version() as v').get() as { v: string };
      expect(vec.v).toMatch(/^v?\d/);
      const driver = selectedTestDriver();
      const cipher = db.pragma('cipher', { simple: true });
      if (driver === 'sqlcipher') {
        expect(cipher).toBe('sqlcipher');
        // The file really is keyed: a second connection without the key cannot read it.
        db.exec('CREATE TABLE canary (v TEXT)');
        const Cipher = cipherDatabaseConstructor();
        const keyless = new Cipher(db.name);
        try {
          expect(() => keyless.prepare('SELECT count(*) FROM sqlite_master').get()).toThrow(
            /not a database|encrypted/i,
          );
        } finally {
          keyless.close();
        }
      } else {
        expect(cipher).toBeUndefined();
      }
    } finally {
      db.close();
    }
  });
});
