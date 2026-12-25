---
id: TRG-GUIDE-SQLCIPHER
title: SQLCipher compatibility profile
status: draft
owner: trageti maintainers
version: 0.2.0
last-reviewed: 2026-12-25
supersedes: []
---

# SQLCipher compatibility profile

trageti does not encrypt anything and does not handle key material (invariant INV-10). This profile describes how a host stores trageti data inside a SQLCipher-encrypted database, what was tested, and what does not work. Statements below were verified by the tests named in each section unless marked **unverified**.

## The contract

1. The **host** opens the database with a SQLCipher-capable driver, applies the cipher configuration and key as the first statements on the connection, and then passes the open handle to trageti with `TragetiStore.create({ database: handle })` or `new TragetiStore(handle, options)`.
2. trageti never receives, stores, logs or requires the key. There is no encryption flag.
3. Set `requireHostHandle: true` on `TragetiStore.create`. trageti then refuses a string path (a `ValidationError`, raised before any file is opened or created), so a host that means to be encrypted cannot silently create a plaintext file by passing a path by mistake. trageti does not inspect whether the handle is keyed; that remains the host's responsibility.
4. `prepareDatabase` rejects the pragma keys `key`, `rekey`, `hexkey`, `textkey` and any `cipher*` key in `prepare.pragmas`, with a `ValidationError` that does not echo the value. Apply them yourself, before the handle reaches trageti.
5. The driver must expose the `better-sqlite3` API, including `loadExtension` (trageti loads `sqlite-vec` through it).

## Installing a drop-in fork

`better-sqlite3` is an optional peer dependency. `import 'trageti'` does not resolve it; trageti loads it lazily and throws `MissingPeerDependencyError` only when it must open a database path itself. Two supported routes:

- **Primary: npm alias.** Install the fork under the name `better-sqlite3`, so that every consumer of that name, including trageti, gets the fork:

  ```sh
  npm install better-sqlite3@npm:better-sqlite3-multiple-ciphers sqlite-vec trageti
  ```

  Verified by the e2e test `test/e2e/lazy-driver.test.ts` (alias fixture opens a path through the CJS entry point).

- **Fork under its own name.** Install `better-sqlite3-multiple-ciphers` without `better-sqlite3`, import it yourself, and always pass a handle. Verified by the same test (write-and-retrieve journey with ESM and CJS entry points, no `better-sqlite3` resolvable).

## Minimal host example

```ts
import Database from 'better-sqlite3-multiple-ciphers';
import * as sqliteVec from 'sqlite-vec';
import { TragetiStore } from 'trageti';

const db = new Database('/path/to/clinical.db'); // a file; see "Unsupported cases"
db.pragma("cipher = 'sqlcipher'"); // first statements: cipher, then key
db.pragma('legacy = 4');
db.pragma(`key = '${hostKeyFromYourKeyStore}'`); // the host's key handling; trageti never sees it

// The connection is yours: trageti does not change its settings or load
// extensions into it. Set what trageti relies on yourself.
db.pragma('journal_mode = WAL'); // needed for more than one process
db.pragma('busy_timeout = 5000');
sqliteVec.load(db); // needed for vector namespaces

const store = await TragetiStore.create({
  database: db,
  requireHostHandle: true,
  namespace: 'patient-123',
  embeddingDimension: 384,
  embeddingProvider,
});
```

trageti does not prepare a connection the host opened (owner decision D-16): it leaves the journal mode, busy timeout and temp store as they are, and loads no extension. The connection verifier turns on foreign-key enforcement, which trageti requires. To have trageti apply its usual preparation instead, pass `prepare: {}` (or specific options) to `TragetiStore.create`.

## Tested driver and version pairs

| Driver                             | Driver version | Bundled SQLite | sqlite-vec | Node    | Platform  | Cipher configuration                 |
| ---------------------------------- | -------------- | -------------- | ---------- | ------- | --------- | ------------------------------------ |
| `better-sqlite3-multiple-ciphers`  | 13.2.0         | 3.54.1         | 0.1.9      | 22.23.5 | Linux x64 | `cipher = 'sqlcipher'`, `legacy = 4` |
| `better-sqlite3` (plain reference) | 11.10.0        | 3.49.2         | 0.1.9      | 22.23.5 | Linux x64 | none                                 |

Other platforms, Node versions and other drivers are **unverified**. The CI job `sqlcipher` runs on Node 22 on Linux.

## What the tests prove

`test/integration/sqlcipher-profile.test.ts` (file-backed keyed databases):

- `sqlite-vec` loads into the keyed connection; vec0 insert and KNN return the expected neighbours.
- FTS5 tables work.
- WAL mode holds, including after trageti initialises its schema; the cipher is active on the handle.
- Golden retrieval queries (BM25, vector, hybrid, with temporal anchors) return the same ids and the same scores as the plain driver on the same data.
- `PRAGMA rekey` followed by reopening with the new key preserves retrieval results; the old key no longer opens the file.
- A `VACUUM INTO` copy retrieves identically with the key, and cannot be read without a key or with a wrong key.
- The raw bytes of the keyed file (including WAL and SHM files) do not contain a seeded plaintext canary; the plain-driver file with the same data does, which shows the test exercises real encryption.
- `requireHostHandle: true` refuses a path and creates no file.

`npm run test:sqlcipher` additionally runs the whole unit, integration and e2e suites with `openTestDb()` returning a keyed file-backed connection (`TRAGETI_TEST_DRIVER=sqlcipher`). Result with the pair above: 63 files, 699 tests passed. Tests that open their own plain connection or pass a path or `:memory:` to trageti bypass the switch and still run on the plain driver.

## Unsupported cases and limitations

- **In-memory databases.** SQLCipher cannot key `:memory:` ("Setting key not supported for in-memory or temporary databases"). A keyed database must be a file. Verified.
- **The driver's `db.backup()`.** With `better-sqlite3-multiple-ciphers` 13.2.0, `backup()` on a keyed source rejects with "backup is not supported with incompatible source and target databases", because the wrapper opens the target without the key. Use `VACUUM INTO '<path>'` instead; the copy is encrypted with the same key (verified). A newer driver may fix this; the profile test that pins the failure will then fail and this guide must be updated.
- **Wrong key surfaces at the first statement.** Opening with a wrong or missing key fails with "file is not a database" at the first statement that reads the file, which in the example above is the first pragma trageti or the host runs. Verified.
- **Network filesystems.** SQLite WAL mode requires shared memory between processes on one host and is not reliable on network filesystems. This is a general SQLite property, not specific to encryption. **Unverified here** (not tested).
- **Drivers without `loadExtension`.** `sqlite-vec` cannot be loaded; use vectorless (BM25-only) namespaces and do not load the extension. Vectorless operation is tested on the plain driver only; the keyed run of it is **unverified** apart from the shared suite run.
- **Mixed drivers in one process.** In one test run the plain `better-sqlite3` and the fork were loaded into the same Node process and the process crashed intermittently with `free(): invalid pointer` (it did not reproduce in a standalone script that loaded both). The cause is **unconfirmed**. `npm run test:sqlcipher` therefore runs one process per test file. Hosts should load a single SQLite driver per process.
- **Other cipher schemes** (the fork's default ChaCha20, AES variants) are **unverified**; the tested configuration is `cipher = 'sqlcipher'`, `legacy = 4`.

## Change log

| Version | Date       | Change                                                                                              |
| ------- | ---------- | --------------------------------------------------------------------------------------------------- |
| 0.1.0   | 2026-12-25 | Initial draft                                                                                       |
| 0.2.0   | 2026-12-25 | Host example and text updated for decision D-16: trageti does not prepare a host-opened connection. |
