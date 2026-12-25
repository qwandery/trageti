import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TragetiStore, prepareDatabase } from '../../src/index.js';
import type { TragetiStoreOptions } from '../../src/domain/types.js';
import type { LogFields, Logger } from '../../src/internal/logger.js';
import { openTestDb } from '../helpers/openTestDb.js';

/**
 * Opt-in policies for hosts whose namespaces isolate tenants or data subjects:
 * `validation.idPolicy` (TRG-T2-007), `crossNamespaceLinks` (TRG-T2-008),
 * key-pragma rejection (TRG-T2-020) and `requireHostHandle` (decision D-11).
 */
const A = 'tenant-a';
const B = 'tenant-b';

function episode(id: string, namespace: string) {
  return { id, namespace, position: 1, occurredAt: '', type: 'doc', content: 'episode' };
}

function assertion(id: string, namespace: string, episodeId: string, citationId = `${id}:c1`) {
  return {
    id,
    namespace,
    type: 'fact',
    content: 'content',
    validFrom: 1,
    validUntil: null,
    confidence: 1,
    sourceEpisodeId: episodeId,
    supersedesId: null,
    entityId: null,
    entityType: null,
    citations: [{ id: citationId, episodeId, sourceRef: 'ref', excerpt: 'excerpt' }],
  };
}

function link(id: string, namespace: string, fromId: string, toId: string, episodeId: string) {
  return {
    id,
    namespace,
    fromId,
    toId,
    linkType: 'related',
    validFrom: 1,
    validUntil: null,
    sourceEpisodeId: episodeId,
  };
}

async function twoTenants(options: Partial<TragetiStoreOptions> = {}): Promise<TragetiStore> {
  const store = await TragetiStore.create({ database: openTestDb(), namespace: A, ...options });
  await store.initNamespace(B);
  await store.writeEpisode(episode(`${A}:ep`, A));
  await store.writeEpisode(episode(`${B}:ep`, B));
  await store.writeAssertion(assertion(`${A}:a1`, A, `${A}:ep`));
  await store.writeAssertion(assertion(`${A}:a2`, A, `${A}:ep`));
  await store.writeAssertion(assertion(`${B}:b1`, B, `${B}:ep`));
  return store;
}

const PREFIX = { validation: { idPolicy: 'namespace-prefix' } } as const;

describe("validation.idPolicy: 'namespace-prefix' (TRG-T2-007)", () => {
  it('is off by default: unprefixed IDs are accepted', async () => {
    const store = await TragetiStore.create({ database: openTestDb(), namespace: A });
    await store.writeEpisode(episode('ep-1', A));
    await expect(store.writeAssertion(assertion('a-1', A, 'ep-1', 'c-1'))).resolves.toMatchObject({ id: 'a-1' });
    await store.close();
  });

  it('rejects an unprefixed or wrongly prefixed episode ID', async () => {
    const store = await twoTenants(PREFIX);
    for (const id of ['ep-2', `${B}:ep-2`, `${A}ep-2`]) {
      await expect(store.writeEpisode({ ...episode(id, A), position: 2 })).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        message: expect.stringContaining(`episode id "${id}" must start with "${A}:"`) as unknown,
      });
    }
    await expect(store.writeEpisode({ ...episode(`${A}:ep-2`, A), position: 2 })).resolves.toMatchObject({
      id: `${A}:ep-2`,
    });
    await store.close();
  });

  it('rejects an unprefixed assertion ID and an unprefixed citation ID, reporting both', async () => {
    const store = await twoTenants(PREFIX);
    await expect(store.writeAssertion(assertion('a9', A, `${A}:ep`, 'c9'))).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      errors: expect.arrayContaining([
        expect.stringContaining('assertion id "a9"'),
        expect.stringContaining('citation id "c9"'),
      ]) as unknown,
    });
    await expect(store.writeAssertion(assertion(`${A}:a9`, A, `${A}:ep`, 'c9'))).rejects.toMatchObject({
      errors: [expect.stringContaining('citation id "c9"')] as unknown,
    });
    await store.close();
  });

  it('rejects an unprefixed link ID', async () => {
    const store = await twoTenants(PREFIX);
    await expect(store.writeLink(link('l1', A, `${A}:a1`, `${A}:a2`, `${A}:ep`))).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.stringContaining('link id "l1"') as unknown,
    });
    await expect(store.writeLink(link(`${A}:l1`, A, `${A}:a1`, `${A}:a2`, `${A}:ep`))).resolves.toMatchObject({
      id: `${A}:l1`,
    });
    await store.close();
  });

  it('rejects an unprefixed late citation ID, using the parent assertion namespace', async () => {
    const store = await twoTenants(PREFIX);
    const late = { assertionId: `${A}:a1`, episodeId: `${A}:ep`, sourceRef: 'ref', excerpt: 'excerpt' };
    await expect(store.writeCitation({ ...late, id: `${B}:c2` })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.stringContaining(`citation id "${B}:c2" must start with "${A}:"`) as unknown,
    });
    await expect(store.writeCitation({ ...late, id: `${A}:c2` })).resolves.toMatchObject({ id: `${A}:c2` });
    await store.close();
  });

  it('applies to every ID kind inside writeEpisodeBundle, and writes nothing on failure', async () => {
    const store = await twoTenants(PREFIX);
    await expect(
      store.writeEpisodeBundle({
        episode: { ...episode('ep-x', A), position: 2 },
        assertions: [assertion('ax', A, 'ep-x', 'cx')],
        links: [link('lx', A, 'ax', `${A}:a1`, 'ep-x')],
      }),
    ).rejects.toMatchObject({
      errors: expect.arrayContaining([
        expect.stringContaining('episode id "ep-x"'),
        expect.stringContaining('assertion id "ax"'),
        expect.stringContaining('citation id "cx"'),
        expect.stringContaining('link id "lx"'),
      ]) as unknown,
    });
    expect(await store.getEpisode('ep-x')).toBeNull();

    await expect(
      store.writeEpisodeBundle({
        episode: { ...episode(`${A}:ep-x`, A), position: 2 },
        assertions: [assertion(`${A}:ax`, A, `${A}:ep-x`)],
        links: [link(`${A}:lx`, A, `${A}:ax`, `${A}:a1`, `${A}:ep-x`)],
      }),
    ).resolves.toMatchObject({ links: [{ id: `${A}:lx` }] });
    await store.close();
  });

  it('rejects an unknown policy value at construction', () => {
    expect(
      () => new TragetiStore(openTestDb(), { namespace: A, validation: { idPolicy: 'uuid' as unknown as 'none' } }),
    ).toThrow(/validation\.idPolicy/);
  });
});

describe('crossNamespaceLinks (TRG-T2-008)', () => {
  function warnLogger(): { logger: Logger; codes: string[]; fields: Array<LogFields | undefined> } {
    const codes: string[] = [];
    const fields: Array<LogFields | undefined> = [];
    const noop = (): void => undefined;
    return {
      codes,
      fields,
      logger: {
        debug: noop,
        info: noop,
        error: noop,
        warn: (code, f) => {
          codes.push(code);
          fields.push(f);
        },
      },
    };
  }

  it("'warn' (default) writes the link and logs TRGT_CROSS_NAMESPACE_LINK as before", async () => {
    const log = warnLogger();
    const store = await twoTenants({ logger: log.logger });
    await expect(store.writeLink(link('l-x', A, `${A}:a1`, `${B}:b1`, `${A}:ep`))).resolves.toMatchObject({
      id: 'l-x',
    });
    expect(log.codes.filter((c) => c === 'TRGT_CROSS_NAMESPACE_LINK')).toHaveLength(1);
    expect(log.fields[log.codes.indexOf('TRGT_CROSS_NAMESPACE_LINK')]).toEqual({ fromNs: A, toNs: B });
    await store.close();
  });

  it("'reject' refuses a link whose target is in another namespace", async () => {
    const log = warnLogger();
    const store = await twoTenants({ crossNamespaceLinks: 'reject', logger: log.logger });
    await expect(store.writeLink(link('l-x', A, `${A}:a1`, `${B}:b1`, `${A}:ep`))).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.stringContaining(`link.toId is in namespace "${B}", not the link namespace "${A}"`) as unknown,
    });
    expect(log.codes).not.toContain('TRGT_CROSS_NAMESPACE_LINK');
    await store.close();
  });

  it("'reject' refuses a link whose source is in another namespace", async () => {
    const store = await twoTenants({ crossNamespaceLinks: 'reject' });
    await expect(store.writeLink(link('l-x', A, `${B}:b1`, `${A}:a1`, `${A}:ep`))).rejects.toMatchObject({
      message: expect.stringContaining('link.fromId is in namespace') as unknown,
    });
    await store.close();
  });

  it("'reject' refuses a link filed under a namespace that holds neither endpoint", async () => {
    const store = await twoTenants({ crossNamespaceLinks: 'reject' });
    await expect(store.writeLink(link('l-x', B, `${A}:a1`, `${A}:a2`, `${B}:ep`))).rejects.toMatchObject({
      errors: [expect.stringContaining('link.fromId'), expect.stringContaining('link.toId')] as unknown,
    });
    await store.close();
  });

  it("'reject' still accepts a link inside one namespace, alone and in a bundle", async () => {
    const store = await twoTenants({ crossNamespaceLinks: 'reject' });
    await expect(store.writeLink(link('l-ok', A, `${A}:a1`, `${A}:a2`, `${A}:ep`))).resolves.toMatchObject({
      id: 'l-ok',
    });
    await expect(
      store.writeEpisodeBundle({
        episode: { ...episode('ep-2', A), position: 2 },
        assertions: [assertion('a-new', A, 'ep-2')],
        links: [link('l-bundle', A, 'a-new', `${B}:b1`, 'ep-2')],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      store.writeEpisodeBundle({
        episode: { ...episode('ep-2', A), position: 2 },
        assertions: [assertion('a-new', A, 'ep-2')],
        links: [link('l-bundle', A, 'a-new', `${A}:a1`, 'ep-2')],
      }),
    ).resolves.toMatchObject({ links: [{ id: 'l-bundle' }] });
    await store.close();
  });

  it('rejects an unknown policy value at construction', () => {
    expect(
      () => new TragetiStore(openTestDb(), { namespace: A, crossNamespaceLinks: 'allow' as unknown as 'warn' }),
    ).toThrow(/crossNamespaceLinks/);
  });
});

describe('key and cipher pragmas are refused (TRG-T2-020)', () => {
  const SECRET = 'correct-horse-battery-staple';

  for (const pragma of [
    'key',
    'rekey',
    'hexkey',
    'hexrekey',
    'textkey',
    'textrekey',
    'KEY',
    'cipher',
    'cipher_page_size',
    'Cipher_Compatibility',
  ]) {
    it(`rejects PRAGMA ${pragma} without echoing its value`, () => {
      const db = new Database(':memory:');
      let caught: unknown;
      try {
        prepareDatabase(db, { pragmas: { [pragma]: SECRET }, loadSqliteVec: false });
      } catch (err) {
        caught = err;
      }
      expect(caught).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(JSON.stringify(caught, Object.getOwnPropertyNames(caught as object))).not.toContain(SECRET);
      expect((caught as Error).message).toContain(`PRAGMA "${pragma}" is not accepted`);
      db.close();
    });
  }

  it('still accepts an ordinary pragma whose name merely contains "key"', () => {
    const db = new Database(':memory:');
    expect(() => prepareDatabase(db, { pragmas: { cache_size: 2000 }, loadSqliteVec: false })).not.toThrow();
    db.close();
  });
});

describe('requireHostHandle (decision D-11)', () => {
  it('refuses a path before any file is opened or created', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trageti-host-handle-'));
    const file = join(dir, 'must-not-exist.db');
    try {
      await expect(
        TragetiStore.create({ database: file, namespace: A, requireHostHandle: true }),
      ).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        message: expect.stringContaining('requireHostHandle') as unknown,
      });
      expect(existsSync(file)).toBe(false);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('accepts a connection the host opened', async () => {
    const store = await TragetiStore.create({ database: openTestDb(), namespace: A, requireHostHandle: true });
    expect((await store.getStats(A)).namespace).toBe(A);
    await store.close();
  });

  it('a path is still accepted when the option is off', async () => {
    const store = await TragetiStore.create({ database: ':memory:', namespace: A });
    await store.close();
  });
});
