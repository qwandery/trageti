// Seeded, deterministic benchmark dataset (TRG-T4-001).
//
// The same seed, size and dimension always produce the same episodes,
// assertions, vectors and queries, on any platform, so results from different
// runs measure the library and not the data.

import { createHash } from 'node:crypto';

/** Named dataset sizes: number of assertions. */
export const SIZES = { '1k': 1_000, '10k': 10_000, '100k': 100_000, '1m': 1_000_000 };

export const ASSERTIONS_PER_EPISODE = 20;
/**
 * Every fifth slot in an episode supersedes the same slot of the previous
 * episode, so each such slot forms supersession chains of up to MAX_CHAIN_LENGTH versions.
 */
export const SUPERSESSION_EVERY = 5;
/**
 * A chain restarts every this many episodes, so no chain is longer than this.
 * trageti refuses to walk a chain deeper than 1000 versions.
 */
export const MAX_CHAIN_LENGTH = 50;
export const TOPIC_COUNT = 64;

const WORDS = [
  'sleep',
  'work',
  'family',
  'exercise',
  'appetite',
  'mood',
  'focus',
  'travel',
  'budget',
  'project',
  'meeting',
  'deadline',
  'garden',
  'reading',
  'music',
  'health',
  'study',
  'weather',
  'market',
  'journey',
  'morning',
  'evening',
  'routine',
  'change',
  'progress',
  'concern',
  'plan',
  'review',
  'result',
  'pattern',
  'energy',
  'stress',
  'support',
  'schedule',
  'decision',
  'memory',
  'habit',
  'goal',
  'report',
  'update',
];

/** mulberry32: a small, fast, well-distributed 32-bit PRNG. */
export function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalize(vector) {
  let sum = 0;
  for (let i = 0; i < vector.length; i++) sum += vector[i] * vector[i];
  const norm = Math.sqrt(sum) || 1;
  for (let i = 0; i < vector.length; i++) vector[i] /= norm;
  return vector;
}

/** Unit vector for a topic centre. */
function topicCentre(seed, topic, dimension) {
  const random = prng(seed ^ Math.imul(topic + 1, 0x9e3779b1));
  const v = new Float32Array(dimension);
  for (let i = 0; i < dimension; i++) v[i] = random() * 2 - 1;
  return normalize(v);
}

/**
 * Create a dataset description. Nothing large is materialised: episodes and
 * vectors are produced on demand so a 1M dataset does not need to fit in memory.
 */
export function createDataset({ size, dimension = 384, seed = 20261225 }) {
  if (!Number.isInteger(size) || size < ASSERTIONS_PER_EPISODE) throw new Error(`invalid size ${String(size)}`);
  if (!Number.isInteger(dimension) || dimension < 2) throw new Error(`invalid dimension ${String(dimension)}`);
  const episodeCount = Math.ceil(size / ASSERTIONS_PER_EPISODE);
  const centres = Array.from({ length: TOPIC_COUNT }, (_unused, topic) => topicCentre(seed, topic, dimension));

  const topicOf = (index) => (Math.imul(index, 2654435761) >>> 0) % TOPIC_COUNT;

  /** Vector for assertion `index`: its topic centre plus seeded noise. */
  function vector(index) {
    const random = prng(seed ^ Math.imul(index + 1, 0x85ebca6b));
    const centre = centres[topicOf(index)];
    const v = new Float32Array(dimension);
    for (let i = 0; i < dimension; i++) v[i] = centre[i] + (random() * 2 - 1) * 0.35;
    return normalize(v);
  }

  function content(index) {
    const random = prng(seed ^ Math.imul(index + 1, 0xc2b2ae35));
    const topic = topicOf(index);
    const words = Array.from({ length: 8 }, () => WORDS[Math.floor(random() * WORDS.length)]);
    return `topic${String(topic)} ${words.join(' ')} item ${String(index)}`;
  }

  /** The episode bundle at `episodeIndex` (0-based), ready for writeEpisodeBundle. */
  function bundle(namespace, episodeIndex) {
    const position = episodeIndex + 1;
    const episodeId = `ep-${String(episodeIndex)}`;
    const first = episodeIndex * ASSERTIONS_PER_EPISODE;
    const count = Math.min(ASSERTIONS_PER_EPISODE, size - first);
    const assertions = [];
    for (let k = 0; k < count; k++) {
      const index = first + k;
      const supersedes = episodeIndex % MAX_CHAIN_LENGTH !== 0 && k % SUPERSESSION_EVERY === 0;
      const text = content(index);
      assertions.push({
        id: `a-${String(index)}`,
        namespace,
        type: 'fact',
        content: text,
        // Later episodes have later values, so a superseding assertion is later than its predecessor.
        validFrom: position * 100 + k,
        confidence: 0.5 + (index % 50) / 100,
        sourceEpisodeId: episodeId,
        ...(supersedes && { supersedesId: `a-${String(index - ASSERTIONS_PER_EPISODE)}` }),
        citations: [
          { id: `c-${String(index)}`, episodeId, sourceRef: `ref-${String(index)}`, excerpt: text.slice(0, 40) },
        ],
      });
    }
    return {
      episode: {
        id: episodeId,
        namespace,
        position,
        occurredAt: new Date(Date.UTC(2020, 0, 1) + episodeIndex * 3_600_000).toISOString(),
        type: 'note',
        content: `episode ${String(episodeIndex)}`,
      },
      assertions,
    };
  }

  /** Whether assertion `index` was superseded by the same slot of the next episode. */
  function isSuperseded(index) {
    const k = index % ASSERTIONS_PER_EPISODE;
    const nextEpisode = Math.floor(index / ASSERTIONS_PER_EPISODE) + 1;
    return (
      k % SUPERSESSION_EVERY === 0 && index + ASSERTIONS_PER_EPISODE < size && nextEpisode % MAX_CHAIN_LENGTH !== 0
    );
  }

  /** `count` deterministic queries: a topic word and a vector near that topic. */
  function queries(count) {
    const random = prng(seed ^ 0x51ed270b);
    return Array.from({ length: count }, (_unused, q) => {
      const topic = Math.floor(random() * TOPIC_COUNT);
      const v = new Float32Array(dimension);
      const centre = centres[topic];
      for (let i = 0; i < dimension; i++) v[i] = centre[i] + (random() * 2 - 1) * 0.2;
      return {
        id: q,
        topic,
        text: `topic${String(topic)} ${WORDS[Math.floor(random() * WORDS.length)]}`,
        embedding: normalize(v),
      };
    });
  }

  /** A digest of sampled content and vectors, recorded in the results manifest. */
  function fingerprint() {
    const hash = createHash('sha256');
    hash.update(JSON.stringify({ size, dimension, seed, episodeCount }));
    const step = Math.max(1, Math.floor(size / 97));
    for (let index = 0; index < size; index += step) {
      hash.update(content(index));
      hash.update(Buffer.from(vector(index).buffer));
    }
    return hash.digest('hex');
  }

  return {
    size,
    dimension,
    seed,
    episodeCount,
    maxAnchor: episodeCount * 100 + ASSERTIONS_PER_EPISODE,
    topicOf,
    vector,
    content,
    bundle,
    isSuperseded,
    queries,
    fingerprint,
    manifest: () => ({
      size,
      dimension,
      seed,
      episodeCount,
      assertionsPerEpisode: ASSERTIONS_PER_EPISODE,
      topics: TOPIC_COUNT,
      fingerprint: fingerprint(),
    }),
  };
}
