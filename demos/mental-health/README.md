# Worked example: mental-health practice memory

A complete, runnable example of trageti configured for sensitive longitudinal records. **All data is synthetic.**

Run it with `npx vitest run demos/mental-health`. The test asserts every property listed below, so the example cannot drift from the library.

## What it shows

| Concern                     | How the example handles it                                                                                                                                                                                                                                                         |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Encryption at rest          | The host opens the database with a SQLCipher-compatible driver and applies the key. trageti never receives the key. `requireHostHandle: true` makes it impossible to create an unencrypted file by passing a path. The test checks that stored text is not readable from the file. |
| Separation between subjects | One namespace per subject. `idPolicy: 'namespace-prefix'` prevents ID collisions, and `crossNamespaceLinks: 'reject'` refuses a link from one subject to another.                                                                                                                  |
| Provenance                  | `requireCitationExcerpt: true`: every assertion quotes the source it came from.                                                                                                                                                                                                    |
| Local embeddings only       | `trageti-embed-openai-compatible` talks to a server on the loopback interface and refuses any other host. The example runs a small deterministic stand-in server.                                                                                                                  |
| Human approval              | Extracted facts start `pending` in a host-declared table. Retrieval for clinical surfaces passes `existsIn` so only approved facts are candidates, before ranking.                                                                                                                 |
| Change over time            | A newer fact supersedes an older one. The temporal anchor answers "what was true then?", and trajectory mode returns the history.                                                                                                                                                  |
| Audit                       | `explain()` names the plan, including the approval gate, without printing values. Repeating a query returns the same results and scores.                                                                                                                                           |
| Logging                     | A capturing logger shows that no assertion text, excerpt or query text is logged.                                                                                                                                                                                                  |
| Erasure                     | `deleteNamespace(namespace, { cascade: true })` removes a subject's rows, including approval rows. `purgeErasedData()` removes physical remnants. Another subject's data is unaffected.                                                                                            |

## What trageti does not do

trageti stores and retrieves what the host gives it. It does not make clinical judgements, it does not decide what should be recorded or approved, and using it does not make a system compliant with any regulation. Key management, access control, backups and retention are the host's responsibility. See [`_docs/guides/sqlcipher-profile.md`](../../_docs/guides/sqlcipher-profile.md).
