# Security Policy

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Report vulnerabilities via [GitHub's private vulnerability reporting](https://github.com/qwandery/trageti/security/advisories/new) or email **support@qwandery.com**.

Include a description of the vulnerability, steps to reproduce, and potential impact. Do not include real personal data in a report; use a synthetic reproduction.

## What to expect

| Step                                   | Target                                             |
| -------------------------------------- | -------------------------------------------------- |
| Acknowledgement of your report         | Within 48 hours, and no later than 3 business days |
| Fix released for a critical issue      | Within 14 days of confirmation                     |
| Fix released for a high-severity issue | Within 30 days of confirmation                     |
| Lower severities                       | In the next regular release                        |

Severity follows CVSS v3.1. If we cannot meet a target we tell you why and give a new date.

## Disclosure and CVEs

- We confirm the issue, prepare a fix on a private branch, and agree a disclosure date with you.
- For a confirmed vulnerability in a published version we publish a GitHub Security Advisory and request a CVE identifier through GitHub.
- The advisory names the affected and fixed versions and gives upgrade guidance. We credit the reporter unless you ask us not to.
- Fixes are released for the latest published line. Pre-release versions are fixed by a newer pre-release.

## Scope

This library operates exclusively on the SQLite database connection provided by the caller. It does not open network connections, write files, or manage secrets. Security responsibilities in scope include:

- SQL injection via library-generated queries
- Data leakage via error messages or logs
- Incorrect enforcement of namespace isolation in queries
