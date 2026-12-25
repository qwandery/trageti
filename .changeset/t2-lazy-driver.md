---
'trageti': patch
---

Load `better-sqlite3` lazily. `import 'trageti'` no longer requires `better-sqlite3` to resolve when the host passes its own open database handle, and `better-sqlite3` is now an optional peer dependency. trageti loads it only when it must open a database path itself, and throws `MissingPeerDependencyError` with an install hint if it is absent. A host that ships a drop-in fork (for example `better-sqlite3-multiple-ciphers`, directly or as an npm alias named `better-sqlite3`) no longer needs the original package installed.
