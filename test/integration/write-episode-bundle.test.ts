import { describe, expect, it } from 'vitest';
import { TragetiStore } from '../../src/index.js';
import type { AssertionValidator, NormalizedNewAssertion } from '../../src/domain/types.js';
import { openTestDb } from '../helpers/openTestDb.js';

describe('writeEpisodeBundle', () => {
  it('writes an episode, assertions, citations, and links atomically', async () => {
    const store = await TragetiStore.create({ database: openTestDb(), namespace: 'bundle', embeddingDimension: 2 });

    await store.writeEpisodeBundle({
      episode: {
        id: 'ep-1',
        namespace: 'bundle',
        position: 1,
        occurredAt: '2026-01-01T00:00:00Z',
        type: 'demo',
        content: 'episode one',
      },
      assertions: [
        assertion('a-1', 'ep-1', 'first assertion'),
        assertion('a-2', 'ep-1', 'second assertion'),
      ],
      links: [
        {
          id: 'l-1',
          namespace: 'bundle',
          fromId: 'a-2',
          toId: 'a-1',
          linkType: 'contextualizes',
          validFrom: 1,
          validUntil: null,
          sourceEpisodeId: 'ep-1',
        },
      ],
    });

    expect(await store.getEpisode('ep-1')).not.toBeNull();
    expect((await store.getAssertions('bundle', { includeSuperseded: true })).map((row) => row.id).sort()).toEqual([
      'a-1',
      'a-2',
    ]);
    expect((await store.getLinksByIds(['l-1'])).map((row) => row.id)).toEqual(['l-1']);
  });

  it('rolls back the whole bundle when a later assertion insert fails', async () => {
    const db = openTestDb();
    const store = await TragetiStore.create({ database: db, namespace: 'bundle', embeddingDimension: 2 });
    await store.writeEpisode({
      id: 'ep-1',
      namespace: 'bundle',
      position: 1,
      occurredAt: '2026-01-01T00:00:00Z',
      type: 'seed',
      content: 'seed',
    });
    await store.writeAssertion(assertion('a-1', 'ep-1', 'seed assertion'));

    await expect(
      store.writeEpisodeBundle({
        episode: {
          id: 'ep-2',
          namespace: 'bundle',
          position: 2,
          occurredAt: '2026-01-02T00:00:00Z',
          type: 'demo',
          content: 'episode two',
        },
        assertions: [
          assertion('a-2', 'ep-2', 'replacement assertion', { supersedesId: 'a-1' }),
          assertion('a-1', 'ep-2', 'duplicate assertion id'),
        ],
      }),
    ).rejects.toThrow();

    expect(await store.getEpisode('ep-2')).toBeNull();
    const predecessor = db.prepare<[string], { valid_until: number | null }>(
      'SELECT valid_until FROM trageti_assertions WHERE id = ?',
    ).get('a-1');
    expect(predecessor?.valid_until).toBeNull();
  });

  it('runs configured assertion validators for bundled assertions', async () => {
    const validator: AssertionValidator = {
      validate(assertion: NormalizedNewAssertion) {
        return assertion.type === 'blocked' ? { valid: false, errors: ['blocked type rejected'] } : { valid: true, errors: [] };
      },
    };
    const store = await TragetiStore.create({
      database: openTestDb(),
      namespace: 'bundle',
      embeddingDimension: 2,
      validators: [validator],
    });

    await expect(
      store.writeEpisodeBundle({
        episode: {
          id: 'ep-v',
          namespace: 'bundle',
          position: 1,
          occurredAt: '2026-01-01T00:00:00Z',
          type: 'demo',
          content: 'episode',
        },
        assertions: [{ ...assertion('a-v', 'ep-v', 'bad'), type: 'blocked' }],
      }),
    ).rejects.toThrow(/blocked type rejected/);

    expect(await store.getEpisode('ep-v')).toBeNull();
  });

  it('rejects duplicate supersedesId values inside one bundle', async () => {
    const store = await TragetiStore.create({ database: openTestDb(), namespace: 'bundle', embeddingDimension: 2 });
    await store.writeEpisode({
      id: 'ep-old',
      namespace: 'bundle',
      position: 1,
      occurredAt: '2026-01-01T00:00:00Z',
      type: 'seed',
      content: 'old',
    });
    await store.writeAssertion(assertion('a-old', 'ep-old', 'old assertion'));

    await expect(
      store.writeEpisodeBundle({
        episode: {
          id: 'ep-new',
          namespace: 'bundle',
          position: 2,
          occurredAt: '2026-01-02T00:00:00Z',
          type: 'demo',
          content: 'new',
        },
        assertions: [
          assertion('a-new-1', 'ep-new', 'new 1', { supersedesId: 'a-old' }),
          assertion('a-new-2', 'ep-new', 'new 2', { supersedesId: 'a-old' }),
        ],
      }),
    ).rejects.toThrow(/duplicate supersedesId/);
  });
});

function assertion(id: string, episodeId: string, content: string, overrides: { supersedesId?: string } = {}) {
  return {
    id,
    namespace: 'bundle',
    type: 'fact',
    content,
    validFrom: episodeId === 'ep-1' ? 1 : 2,
    validUntil: null,
    confidence: 1,
    sourceEpisodeId: episodeId,
    supersedesId: overrides.supersedesId ?? null,
    entityId: id === 'a-2' ? 'entity' : null,
    entityType: id === 'a-2' ? 'thing' : null,
    citations: [
      {
        id: `c-${id}`,
        episodeId,
        sourceRef: 'source',
        excerpt: content,
      },
    ],
  };
}

describe('writeEpisodeBundle — link temporal consistency (TRG-T1-002)', () => {
  const episode = {
    id: 'ep-1',
    namespace: 'bundle',
    position: 1,
    occurredAt: '2026-01-01T00:00:00Z',
    type: 'demo',
    content: 'episode one',
  };

  function bundleLink(validFrom: number, toId = 'a-1') {
    return {
      id: 'l-1',
      namespace: 'bundle',
      fromId: 'a-2',
      toId,
      linkType: 'contextualizes',
      validFrom,
      validUntil: null,
      sourceEpisodeId: 'ep-1',
    };
  }

  it('rejects a bundled link dated before a bundled endpoint, and writes nothing', async () => {
    const store = await TragetiStore.create({ database: openTestDb(), namespace: 'bundle' });
    const late = { ...assertion('a-2', 'ep-1', 'late assertion'), validFrom: 7 };

    await expect(
      store.writeEpisodeBundle({
        episode,
        assertions: [assertion('a-1', 'ep-1', 'first assertion'), late],
        links: [bundleLink(6)],
      }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.stringContaining('fromId validFrom=7, toId validFrom=1') as unknown,
    });
    expect(await store.getEpisode('ep-1')).toBeNull();
    expect(await store.getAssertions('bundle', { includeSuperseded: true })).toEqual([]);

    await expect(
      store.writeEpisodeBundle({
        episode,
        assertions: [assertion('a-1', 'ep-1', 'first assertion'), late],
        links: [bundleLink(7)],
      }),
    ).resolves.toMatchObject({ links: [{ id: 'l-1', validFrom: 7 }] });
    await store.close();
  });

  it('uses the stored validFrom for an endpoint written before the bundle', async () => {
    const store = await TragetiStore.create({ database: openTestDb(), namespace: 'bundle' });
    await store.writeEpisodeBundle({
      episode: { ...episode, id: 'ep-0', position: 0 },
      assertions: [{ ...assertion('a-old', 'ep-0', 'stored assertion'), validFrom: 9 }],
    });

    await expect(
      store.writeEpisodeBundle({
        episode,
        assertions: [assertion('a-2', 'ep-1', 'second assertion')],
        links: [bundleLink(1, 'a-old')],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await store.close();
  });
});
