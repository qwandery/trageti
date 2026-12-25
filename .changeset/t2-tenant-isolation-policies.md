---
'trageti': patch
---

Opt-in policies for hosts whose namespaces isolate tenants or data subjects.

- `validation.idPolicy: 'namespace-prefix'` rejects episode, assertion, link and citation IDs that do not start with `<namespace>:`. Default `'none'`.
- `crossNamespaceLinks: 'reject'` makes `writeLink` and bundle links fail unless the link, its source and its target share one namespace. Default `'warn'` (unchanged behaviour).
- `prepareDatabase({ pragmas })` now rejects `key`, `rekey`, `hexkey`, `textkey` and `cipher*` pragmas, without echoing the value. Hosts apply key material before passing the handle.
- `TragetiStore.create({ requireHostHandle: true })` refuses a string path before any file is opened, so an encrypted host cannot create an unencrypted database by mistake.
