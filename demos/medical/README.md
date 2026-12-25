# Worked example: medication and diagnosis timeline

A runnable example with **synthetic data**. Run it with `npx vitest run demos/medical`; the test asserts every property the example claims.

It uses the shared regulated-domain configuration in [`demos/shared/regulated-store.ts`](../shared/regulated-store.ts): a host-keyed encrypted database, one namespace per subject, namespace-prefixed IDs, no links across subjects, a citation excerpt on every assertion, local embeddings on the loopback interface, and a logger that shows no content is logged. See the [mental-health example](../mental-health/README.md) for the full checklist.

The domain-specific parts are described at the top of [`example.ts`](./example.ts).

trageti stores and retrieves what the host gives it. It makes no legal or clinical judgement, and using it does not make a system compliant with any regulation.
