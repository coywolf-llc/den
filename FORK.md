# Den

Den is a fork of [Cirrus](https://github.com/ascorbic/cirrus), a personal data server (PDS) for the AT Protocol on Cloudflare Workers, written by Matt Kane and the Cirrus contributors. Den keeps the MIT license of Cirrus.

[Dwelling](https://github.com/coywolf-llc/dwelling) maintains Den independently. Preserve the copyright and permission notices in [LICENSE](LICENSE) in copies or substantial portions of the software. The MIT license imposes no upstream submission requirement.

## Rules for this fork

- The `main` branch started from upstream commit `758b7bd`, which contains the `@getcirrus/pds` 0.20.2 release (`d178fef`).
- Each correction is one commit with its own test.
- Keep the upstream remote read-only. Do not submit changes to Cirrus. Do not post security details to other repositories.
- Start a Den branch and draft pull request. Follow [the default branch rules](https://github.com/coywolf-llc/den/rules/30128880). Require green GitHub Actions `test` and `e2e` on the current proposed revision. Recheck after a base or head change. Never bypass protections, push directly or force-push to `main`, or delete `main`. Do not publish preview packages or upstream releases.
- **Owner decision, 2026-12-21 UTC.** During the initial Dwelling buildout, Codex has standing owner approval to publish its own Den branches, open draft PRs, mark them ready and merge them through GitHub after the required checks pass. This permission expires when the initial buildout is complete. After that, obtain explicit owner approval for each merge to `main`. Keep any narrower task restrictions in force.
- Record the merged PR number, tested head, check sources and run links, results, merge revision and UTC time. Recheck that each proposed consumer pin belongs to canonical main. The owner authorized Codex on 2026-12-22 UTC to integrate verified Den revisions into Dwelling during the initial buildout. After buildout each integration requires separate owner approval for the exact pin. Each deployment to the owner’s installation also requires approval.
- The owner authorized the direct push of `17db69f` before the ruleset existed. This historical exception has no PR checks and confers no further permission.
- Count commits ahead of the integrated upstream base with `git rev-list --count <base>..HEAD`. Record the upstream release, exact base and tested artifact digest.
- Dwelling-only behavior stays outside the Cirrus files where that is possible.
- An upstream release must merge in at most one working day with all tests green.
- No hostnames, keys or test data from an installation go into this repository.

## Corrections

| Correction | Commit | Status |
| --- | --- | --- |
| Conditional writes | `f931991` | Owner decision, 2026-12-21 UTC. Leave [#284](https://github.com/ascorbic/cirrus/pull/284) open as filed. No monitoring, updates or follow-up. |
| Local handle and service description | `e92f371` | Tested in Den |
| Subscription close | `46ffefb` | Tested in Den |
| Empty identity rows | `a606271` | Tested in Den |
| Bounded replay and reconnect | `195d134` | Tested in Den |
| Issuer-specific sign-out discovery | `36da67d` | Tested in Den |
| Service request authorization and header scope | `728fe21` | Tested in Den |
| Single decision per authorization request | `8067bd7` | Tested in Den |
| Interrupted subscription and bounded live delivery | `2eb7c00` | [PR 8](https://github.com/coywolf-llc/den/pull/8) |
| Permission cache refresh per account | `17db69f` | [Local comparison](plans/in-progress/den-maintenance.md#permission-refresh--2026-12-21-utc) |
| Per-request service signing | [Service authorization](packages/pds/src/service-auth.ts) | [Local comparison](plans/in-progress/den-maintenance.md#request-scoped-service-signing--2026-12-21-utc) |
| Account-owned permission refresh | [OAuth storage](packages/pds/src/oauth-storage.ts) | [Local comparison](plans/in-progress/den-maintenance.md#account-owned-permission-refresh--2026-12-21-utc) |
| Member routing | [Account selection](packages/pds/src/account-routing.ts) | [Local comparison](plans/in-progress/den-maintenance.md#member-routing--2026-12-21-utc) |
| Repository activation in listings | [Sync handlers](packages/pds/src/xrpc/sync.ts) | [Two-member test](plans/in-progress/den-maintenance.md#repository-activation-in-sync-listings) |
| Scheduled member reads | [Private scheduler](packages/pds/src/member-poll.ts) | [Local comparison](plans/in-progress/den-maintenance.md#scheduled-member-reads--2026-12-23-utc) |
| Member grant retirement | [Private registration and cleanup](packages/pds/src/member-grants.ts) | [Local comparison](plans/in-progress/den-maintenance.md#member-grant-retirement--2026-12-22-utc) |
| Member stream shutdown | [Account object](packages/pds/src/account-do.ts) | [Local comparison](plans/in-progress/den-maintenance.md#member-stream-shutdown--2026-12-21-utc) |
| Durable relay checks per account and provider | [Relay](packages/pds/src/relay.ts) | [PR 6](https://github.com/coywolf-llc/den/pull/6) · [Local comparison](plans/in-progress/den-maintenance.md#durable-relay-checks--2026-12-21-utc) |
| Inactive import replacement | `04a3d07` | [Offline repair](plans/in-progress/den-maintenance.md#offline-repair-of-inactive-import-retries) · [Independent review](plans/in-progress/den-maintenance.md#independent-review-of-the-transfer-repairs--2026-12-26-utc) |
| Verified migration media | `b0c1645` | [Offline verification](plans/in-progress/den-maintenance.md#offline-verification-of-migration-media) · [Independent review](plans/in-progress/den-maintenance.md#independent-review-of-the-transfer-repairs--2026-12-26-utc) |
| Media verification check before a migration changes the destination | `30b93de` | [Independent review](plans/in-progress/den-maintenance.md#independent-review-of-the-transfer-repairs--2026-12-26-utc) |
| Media index of repositories imported earlier | `846779f` | [Independent review](plans/in-progress/den-maintenance.md#independent-review-of-the-transfer-repairs--2026-12-26-utc) |
| Replacement archive read without a second block index | `e44aa8a` | [Independent review](plans/in-progress/den-maintenance.md#independent-review-of-the-transfer-repairs--2026-12-26-utc) |
| Activation over missing media | `1acc46f` | [Independent review](plans/in-progress/den-maintenance.md#independent-review-of-the-transfer-repairs--2026-12-26-utc) |
| Status of an active account with missing media | `005c4dc` | [Independent review](plans/in-progress/den-maintenance.md#independent-review-of-the-transfer-repairs--2026-12-26-utc) |
| Dashboard activation over missing media | [Dashboard](packages/pds/src/cli/commands/dashboard.ts) | [Owner decision](plans/in-progress/den-maintenance.md#dashboard-activation-over-missing-media--2026-12-26-utc) |

[Merge rehearsal and outstanding coverage](plans/in-progress/den-maintenance.md). The tested code at `195d134` was seven commits ahead of `758b7bd`. Its rebuilt PDS entry has SHA-256 `7ed113a089f0c2f9c1c053ab314ee9235db6fc8706ceae301f75711b75e3c86e`.

## Baseline · 2026-12-21 UTC

Before editing Den, built `758b7bd8b8df0791cbfca164e264b5eed9822e53` with Node 26.15.1 and pnpm 11.24.0 using the frozen lockfile. The tag `@getcirrus/pds@0.20.2` resolves to `d178fef55cc8ffef3a1ec06cebc54ee8113f1b94`. All 73 upstream release tags matched on Den.

Run `pnpm install --ignore-scripts --frozen-lockfile`, `pnpm --filter '@getcirrus/pds...' build` and `pnpm --dir packages/pds pack` on the unmodified base. Compare extracted regular files by path against the registry tarball after verifying its integrity. All seven paths and file contents matched, including both source maps. The compressed archives differed. The 235,087-byte entry has SHA-256 `b73025ccc1be4226bd1dea35f41d754dcfb71f98f68c6a0f2fe349b7c87d39b5`.

This comparison establishes a source baseline. It does not approve a release or enable publishing.
