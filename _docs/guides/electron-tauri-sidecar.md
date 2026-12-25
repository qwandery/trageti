---
id: TRG-GUIDE-SIDECAR
title: Bundling trageti in Electron and Tauri applications
status: draft
owner: trageti maintainers
version: 0.1.0
last-reviewed: 2026-12-25
supersedes: []
---

# Bundling trageti in Electron and Tauri applications

trageti depends on two native components: the SQLite driver (`better-sqlite3` or a drop-in fork) and, for vector namespaces, the `sqlite-vec` loadable extension. A desktop bundler changes where those files live, so both need attention. This guide covers what to do.

**Verification status.** The `sqliteVecPath` mechanism is tested on Linux x64 (`test/integration/sqlite-vec-path.test.ts`). The Electron and Tauri recipes below follow each tool's documented behaviour. They have **not yet been smoke-tested with a bundled application on macOS, Windows and Linux**; that test is roadmap requirement TRG-T3-012 and is still open. Treat the recipes as a starting point until it is done.

## 1. The two native pieces

| Piece         | What it is                                                                                                                                            | What bundling breaks                                                                                                                          |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| SQLite driver | A Node native addon (`.node` file) built for a specific Node ABI.                                                                                     | Electron ships its own Node ABI, so an addon built for system Node does not load. Archives such as `asar` cannot hold a loadable native file. |
| `sqlite-vec`  | A loadable extension (`vec0.so`, `vec0.dylib`, `vec0.dll`), shipped in a per-platform npm package and located at runtime by the `sqlite-vec` package. | Bundlers that inline JavaScript drop the per-platform package, so the extension cannot be found.                                              |

## 2. Loading `sqlite-vec` from a bundled path

Ship the extension file for each platform beside your application and give trageti its absolute path:

```typescript
import { join } from 'node:path';
import { TragetiStore } from 'trageti';

const extension = { linux: 'vec0.so', darwin: 'vec0.dylib', win32: 'vec0.dll' }[process.platform];

const store = await TragetiStore.create({
  database: dbPath,
  namespace: 'my-namespace',
  embeddingDimension: 384,
  prepare: { sqliteVecPath: join(resourcesDir, 'sqlite-vec', extension) },
});
```

- The path must be absolute and the file must exist; otherwise a `ValidationError` is thrown before anything is loaded.
- A file that is not a loadable extension for the current platform and architecture produces `MissingPeerDependencyError`.
- Copy the file at build time from the per-platform package, for example `node_modules/sqlite-vec-darwin-arm64/vec0.dylib`. `require('sqlite-vec').getLoadablePath()` returns it for the build machine's platform.
- Ship one file per platform and architecture you support. An extension runs native code: load only the file you ship, never a user-supplied path.
- If you open the connection yourself, load the extension yourself with `db.loadExtension(path)`; trageti does not change a connection the host opened.

## 3. Electron

1. **Rebuild the driver for Electron's ABI.** Use `@electron/rebuild` (or `electron-builder`'s built-in rebuild) so `better-sqlite3` matches the Electron version. Rebuild again whenever Electron is upgraded.
2. **Keep native files out of the archive.** Mark the driver and the extension as unpacked, for example with `asarUnpack: ["**/node_modules/better-sqlite3/**", "**/sqlite-vec/**"]` in `electron-builder`. A native file inside `app.asar` cannot be loaded.
3. **Resolve the unpacked path at runtime.** In a packaged application the unpacked files live under `process.resourcesPath` in `app.asar.unpacked`. Build the `sqliteVecPath` from there, and from the project directory during development.
4. **Run trageti in the main process or a utility process**, not in a renderer. It needs Node file and native-module access.

## 4. Tauri (Node sidecar)

Tauri applications are Rust with a web view, so trageti runs in a Node subprocess (a sidecar).

1. **Bundle a Node runtime and your sidecar script**, or compile the sidecar to a single executable. Native addons and loadable extensions cannot be embedded in a single-file executable: ship them as separate resource files.
2. **Ship the native files as resources.** List the driver's `.node` file and the `sqlite-vec` extension under the bundle's resources for each target platform.
3. **Pass the resource directory to the sidecar** (an argument or environment variable set by the Rust side), and build `sqliteVecPath` from it.
4. **Match architectures.** A universal macOS build needs both the arm64 and the x64 driver and extension, selected at runtime by `process.arch`.

## 5. Checks to run on every platform you ship

- The packaged application opens a store, writes, indexes a vector and retrieves it.
- The packaged application starts with networking disabled.
- A wrong or missing extension file produces the typed errors in §2, not a crash.
- An upgrade of Electron, Node or `sqlite-vec` is followed by a rebuild and by this checklist.

## Change log

| Version | Date       | Change                                                                                                   |
| ------- | ---------- | -------------------------------------------------------------------------------------------------------- |
| 0.1.0   | 2026-12-25 | Initial guide. The bundled-application smoke test on three operating systems is still open (TRG-T3-012). |
