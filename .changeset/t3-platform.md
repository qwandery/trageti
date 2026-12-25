---
'trageti': minor
---

Platform floor and packaging for the 1.0 line.

- **Node 22 or later is required** (`engines.node >=22.0.0`; the build targets Node 22). Node 18 and 20 are no longer supported.
- The `better-sqlite3` peer floor is `>=11.0.0`, the lowest tested major. The `sqlite-vec` peer range is bounded to `^0.1.6`.
- New `prepareDatabase({ sqliteVecPath })`: load the `sqlite-vec` extension from an absolute path, for applications that bundle it (Electron, Tauri sidecars).
- New guides: `_docs/migration-to-1.0.md` and `_docs/guides/electron-tauri-sidecar.md`.
- `SECURITY.md` states response and fix targets and the CVE process.
