// Regression comparison for benchmark results (TRG-T4-004).
//
// A tracked metric that is more than `tolerance` worse than the checked-in
// baseline fails the comparison, unless a dated waiver names it.

/** Which direction is "worse" for each kind of metric. */
export const HIGHER_IS_BETTER = [/^recallAt10\./, /PerSecond$/];

export function higherIsBetter(metric) {
  return HIGHER_IS_BETTER.some((pattern) => pattern.test(metric));
}

/** Flatten `{ a: { b: 1 } }` to `{ 'a.b': 1 }`, keeping numeric leaves only. */
export function flattenMetrics(value, prefix = '', out = {}) {
  for (const [key, child] of Object.entries(value ?? {})) {
    const name = prefix ? `${prefix}.${key}` : key;
    if (typeof child === 'number' && Number.isFinite(child)) out[name] = child;
    else if (child && typeof child === 'object') flattenMetrics(child, name, out);
  }
  return out;
}

/**
 * @param {{ metrics: object }} baseline Only metrics present here are tracked.
 * @param {{ metrics: object }} current
 * @param {{ tolerance?: number; waivers?: Array<{ metric: string; reason: string; expires: string }>; today?: Date }} [options]
 */
export function compareResults(baseline, current, options = {}) {
  const tolerance = options.tolerance ?? 0.1;
  const today = options.today ?? new Date();
  const activeWaivers = new Set();
  const problems = [];
  for (const waiver of options.waivers ?? []) {
    const expires = new Date(`${waiver?.expires}T23:59:59Z`);
    if (!waiver?.metric || !waiver.reason || Number.isNaN(expires.getTime()))
      problems.push(`invalid waiver: ${JSON.stringify(waiver)}`);
    else if (expires < today) problems.push(`waiver for ${waiver.metric} expired on ${waiver.expires}`);
    else activeWaivers.add(waiver.metric);
  }

  const base = flattenMetrics(baseline.metrics);
  const now = flattenMetrics(current.metrics);
  const regressions = [];
  const waived = [];
  const improvements = [];
  for (const [metric, expected] of Object.entries(base)) {
    const actual = now[metric];
    if (actual === undefined) {
      problems.push(`tracked metric ${metric} is missing from the current results`);
      continue;
    }
    // Relative change in the "worse" direction; positive means a regression.
    const worse = higherIsBetter(metric)
      ? (expected - actual) / (expected || 1)
      : (actual - expected) / (expected || 1);
    const line = `${metric}: baseline ${String(expected)}, now ${String(actual)} (${(worse * 100).toFixed(1)}% worse)`;
    if (worse > tolerance) (activeWaivers.has(metric) ? waived : regressions).push(line);
    else if (worse < -tolerance) improvements.push(`${metric}: baseline ${String(expected)}, now ${String(actual)}`);
  }
  return {
    ok: regressions.length === 0 && problems.length === 0,
    regressions,
    waived,
    improvements,
    problems,
    tracked: Object.keys(base).length,
  };
}
