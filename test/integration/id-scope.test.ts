import { describe, expect, it } from 'vitest';
import { TragetiStore } from '../../src/store/TragetiStore.js';
import { openTestDb } from '../helpers/openTestDb.js';
import { citationFor } from '../fixtures/scenario.js';

/**
 * IDs are database-global (README "Choosing IDs", TRG-T1-013). These tests pin
 * the documented behaviour so the README cannot drift from the implementation.
 */
describe('ID scope is database-global', () => {
  async function twoNamespaces(): Promise<TragetiStore> {
    const store = await TragetiStore.create({ database: openTestDb(), namespace: 'tenant-a' });
    await store.initNamespace('tenant-b');
    for (const namespace of ['tenant-a', 'tenant-b']) {
      await store.writeEpisode({
        id: `${namespace}:ep-1`,
        namespace,
        position: 1,
        occurredAt: '',
        type: 'doc',
        content: 'episode',
      });
    }
    return store;
  }

  function assertion(id: string, namespace: string) {
    return {
      id,
      namespace,
      type: 'fact',
      content: 'content',
      validFrom: 1,
      validUntil: null,
      confidence: 1,
      sourceEpisodeId: `${namespace}:ep-1`,
      supersedesId: null,
      entityId: null,
      entityType: null,
      citations: [citationFor(id, `${namespace}:ep-1`)],
    };
  }

  it('rejects an assertion ID already used in another namespace', async () => {
    const store = await twoNamespaces();
    await store.writeAssertion(assertion('a-1', 'tenant-a'));
    await expect(store.writeAssertion(assertion('a-1', 'tenant-b'))).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await store.close();
  });

  it('rejects an episode ID already used in another namespace', async () => {
    const store = await twoNamespaces();
    await expect(
      store.writeEpisode({
        id: 'tenant-a:ep-1',
        namespace: 'tenant-b',
        position: 2,
        occurredAt: '',
        type: 'doc',
        content: 'episode',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await store.close();
  });

  it('namespace-prefixed IDs keep the same local ID usable in both namespaces', async () => {
    const store = await twoNamespaces();
    await store.writeAssertion(assertion('tenant-a:a-1', 'tenant-a'));
    await expect(store.writeAssertion(assertion('tenant-b:a-1', 'tenant-b'))).resolves.toMatchObject({
      id: 'tenant-b:a-1',
    });
    await store.close();
  });
});
