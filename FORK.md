# Den

Den is a fork of [Cirrus](https://github.com/ascorbic/cirrus), a personal data server (PDS) for the AT Protocol on Cloudflare Workers, written by Matt Kane and the Cirrus contributors. Den keeps the MIT license of Cirrus.

Den exists because [Dwelling](https://github.com/coywolf-llc/dwelling) needs a set of corrections to Cirrus before it can depend on it. Den maintains its own fixes. Publication here does not require a submission to Cirrus.

## Rules for this fork

- The `main` branch started from upstream commit `758b7bd`, which contains the `@getcirrus/pds` 0.20.2 release (`d178fef`).
- Each correction is one commit with its own test.
- Keep the upstream remote read-only. Record any existing upstream reference below. Do not post changes or security details to other repositories.
- Submit changes to Den on branches with tests and draft pull requests. The owner merges. Publish neither preview packages nor upstream releases from this fork.
- Count commits ahead of the integrated upstream base with `git rev-list --count <base>..HEAD`. Record the upstream release, exact base and tested artifact digest.
- Dwelling-only behavior stays outside the Cirrus files where that is possible.
- An upstream release must merge in at most one working day with all tests green.
- No hostnames, keys or test data from an installation go into this repository.

## Corrections

| Correction | Commit | Upstream pull request | Status |
| --- | --- | --- | --- |
| Conditional put | Pending Den verification | [#284](https://github.com/ascorbic/cirrus/pull/284) | Existing patch, open when checked on 2026-12-21 UTC |

## Baseline · 2026-12-21 UTC

Before editing Den, built `758b7bd8b8df0791cbfca164e264b5eed9822e53` with Node 26.15.1 and pnpm 11.24.0 using the frozen lockfile. The tag `@getcirrus/pds@0.20.2` resolves to `d178fef55cc8ffef3a1ec06cebc54ee8113f1b94`. All 73 upstream release tags matched on Den.

Run `pnpm install --ignore-scripts --frozen-lockfile`, `pnpm --filter '@getcirrus/pds...' build` and `pnpm --dir packages/pds pack` on the unmodified base. Compare extracted regular files by path against the registry tarball after verifying its integrity. All seven paths and file contents matched, including both source maps. The compressed archives differed. The 235,087-byte entry has SHA-256 `b73025ccc1be4226bd1dea35f41d754dcfb71f98f68c6a0f2fe349b7c87d39b5`.

This comparison establishes a source baseline. It does not approve a release or enable publishing.
