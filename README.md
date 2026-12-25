<p align="center"><a href="https://github.com/coywolf-llc"><img src="https://avatars.githubusercontent.com/u/46551471?s=120&amp;v=4" width="60" height="60" alt="Coywolf"></a></p>
<h1 align="center">Den</h1>
<p align="center"><strong>A personal data server for the AT Protocol, built for Dwelling by Coywolf</strong></p>

Den is [Coywolf’s](https://github.com/coywolf-llc) independent fork of [CIRRUS](https://github.com/ascorbic/cirrus), created by Matt Kane and the Cirrus contributors. It runs on Cloudflare Workers and lets one installation of Dwelling host multiple [AT Protocol](https://atproto.com) accounts, each with its own identity, signing key, and repository.

A personal data server (PDS) stores the records behind an account, including its profile, posts, and follows. When a member publishes a post, Den signs the repository update with that member’s key and makes the change available to the network. Other services can then index the post and show it in feeds.

> [!NOTE]
> Den is experimental. Dwelling builds from a specific Git commit. The six `@coywolf` packages are prepared for version `0.1.0`. Publication is on hold until Dwelling’s feasibility gates are complete and the owner approves the release. [Build and test locally](#build-and-test-locally) using test accounts.

## What Den adds to CIRRUS

Cirrus provides the single-account PDS, including repository sync, media storage, OAuth, passkeys, and migration tools. Den keeps that standalone mode and adds an optional way for a host application to manage multiple members.

- **Separate accounts on one Worker.** The host looks up the active member by hostname. Den checks that the member owns the selected SQLite-backed Durable Object. A handle change leaves the member’s repository in place.
- **Per-member authorization.** Den signs service requests with the selected member’s key and refreshes permissions within that account. The host can revoke one tracked app connection without signing the member out of other sessions.
- **Scheduled reads.** A trusted scheduler can fetch one page of a member’s timeline or notifications from the Bluesky AppView. The host must authorize each read. This helper has no public HTTP endpoint.
- **Federation and reconnects.** Den tracks relay checks separately for each account and provider, limits how much history a subscriber can replay at once, and closes the member’s streams on deactivation.

The fork also corrects conditional writes, local handle resolution, and sign-out discovery. See the [fork history](FORK.md) for individual changes and tests.

## Integrating Den

The host application manages the member directory, provisions credentials, and decides when access ends. Den handles repository operations and synchronization. Standalone mode uses Cloudflare R2 for media. Member mode currently excludes blobs and Spaces.

Start with the [member routing example](packages/pds/test/fixtures/pds-worker/members.ts) and the [integration notes](plans/in-progress/den-maintenance.md). The example uses temporary test data. For member mode, use a separate Durable Object namespace and build the [PDS](packages/pds/) and [OAuth provider](packages/oauth-provider/) from the same revision.

## Packages

| Package | Purpose |
| --- | --- |
| [`@coywolf/den`](packages/pds/) | Personal data server and `pds` command |
| [`@coywolf/den-oauth-provider`](packages/oauth-provider/) | OAuth authorization |
| [`@coywolf/den-spaces`](packages/spaces/) | AT Protocol spaces |
| [`@coywolf/den-space-conformance`](packages/space-conformance/) | Spaces compatibility tests |
| [`@coywolf/create-den`](packages/create-pds/) | Standalone project generator |
| [`@coywolf/upgrade-den`](packages/upgrade-pds/) | Upgrade planning for Den projects |

Den starts its own version history at `0.1.0`. Older source builds used the CIRRUS version numbers. If you use a pinned source build, keep that pin until you have tested the transition. The npm updater expects a published Den version.

## Build and test locally

Use Node.js 26 and the pnpm version specified in [package.json](package.json).

```bash
git clone https://github.com/coywolf-llc/den.git
cd den
pnpm install --frozen-lockfile
pnpm build
pnpm check
pnpm test
```

To inspect a standalone project without installing packages or deploying anything, run `node packages/create-pds/dist/index.js my-den --yes --skip-install --skip-init --skip-git` in the checkout. The generated project pins the Den version used to build the generator. Installing it from npm requires that version to be published.

[Maintainer release checklist](RELEASING.md) · [Upstream policy](FORK.md)

Before migrating an account, back up its data and signing key. For `did:plc` accounts, review [rotation and recovery keys](packages/pds/README.md#rotation-and-recovery-keys) and store the recovery key separately.

## License

[MIT](LICENSE). Copyright for Cirrus belongs to Matt Kane and the Cirrus contributors. Changes in this fork are copyright © 2026 Coywolf LLC and the Den contributors.
