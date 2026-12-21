# Den

Den is a fork of [Cirrus](https://github.com/ascorbic/cirrus), a personal data server (PDS) for the AT Protocol on Cloudflare Workers, written by Matt Kane and the Cirrus contributors. Den keeps the MIT license of Cirrus.

[Dwelling](https://github.com/coywolf-llc/dwelling) maintains Den independently. Preserve the copyright and permission notices in [LICENSE](LICENSE) in copies or substantial portions of the software. The MIT license imposes no upstream submission requirement.

## Rules for this fork

- The `main` branch started from upstream commit `758b7bd`, which contains the `@getcirrus/pds` 0.20.2 release (`d178fef`).
- Each correction is one commit with its own test.
- Keep the upstream remote read-only. Do not submit changes to Cirrus. Do not post security details to other repositories.
- Start a Den branch and draft pull request. The builder may mark its own PR ready and merge it under [the default branch rules](https://github.com/coywolf-llc/den/rules/30128880) after both `test` and `e2e` pass for the current revision. Recheck after a base or head change. No bypass, direct or force push, or branch deletion on main. Do not publish preview packages or upstream releases.
- Record the merged PR number, tested head, check sources and run links, results, merge revision and UTC time. Recheck that each proposed consumer pin belongs to canonical main. Dwelling integration requires separate owner approval for the exact pin. Each deployment to the owner’s installation also requires approval.
- The owner authorized the direct push of `17db69f` before the ruleset existed. This historical exception has no PR checks and confers no further permission.
- Count commits ahead of the integrated upstream base with `git rev-list --count <base>..HEAD`. Record the upstream release, exact base and tested artifact digest.
- Dwelling-only behavior stays outside the Cirrus files where that is possible.
- An upstream release must merge in at most one working day with all tests green.
- No hostnames, keys or test data from an installation go into this repository.

## Corrections

| Correction | Commit | Status |
| --- | --- | --- |
| Conditional writes | `f931991` | Existing [#284](https://github.com/ascorbic/cirrus/pull/284) open on 2026-12-21 UTC. Recommend leaving it as filed, pending the owner’s decision. No follow-up planned. |
| Local handle and service description | `e92f371` | Tested in Den |
| Subscription close | `46ffefb` | Tested in Den |
| Empty identity rows | `a606271` | Tested in Den |
| Bounded replay and reconnect | `195d134` | Tested in Den |
| Issuer-specific sign-out discovery | `36da67d` | Tested in Den |
| Service request authorization and header scope | `728fe21` | Tested in Den |
| Single decision per authorization request | `8067bd7` | Tested in Den |
| Permission cache refresh per account | `17db69f` | [Local comparison](plans/in-progress/den-maintenance.md#permission-refresh--2026-12-21-utc) |

[Merge rehearsal and outstanding coverage](plans/in-progress/den-maintenance.md). The tested code at `195d134` was seven commits ahead of `758b7bd`. Its rebuilt PDS entry has SHA-256 `7ed113a089f0c2f9c1c053ab314ee9235db6fc8706ceae301f75711b75e3c86e`.

## Baseline · 2026-12-21 UTC

Before editing Den, built `758b7bd8b8df0791cbfca164e264b5eed9822e53` with Node 26.15.1 and pnpm 11.24.0 using the frozen lockfile. The tag `@getcirrus/pds@0.20.2` resolves to `d178fef55cc8ffef3a1ec06cebc54ee8113f1b94`. All 73 upstream release tags matched on Den.

Run `pnpm install --ignore-scripts --frozen-lockfile`, `pnpm --filter '@getcirrus/pds...' build` and `pnpm --dir packages/pds pack` on the unmodified base. Compare extracted regular files by path against the registry tarball after verifying its integrity. All seven paths and file contents matched, including both source maps. The compressed archives differed. The 235,087-byte entry has SHA-256 `b73025ccc1be4226bd1dea35f41d754dcfb71f98f68c6a0f2fe349b7c87d39b5`.

This comparison establishes a source baseline. It does not approve a release or enable publishing.
