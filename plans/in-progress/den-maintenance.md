## Den source comparison · 2026-12-21 UTC

Rehearsed an upgrade from `@getcirrus/pds@0.20.1` to `@getcirrus/pds@0.20.2` locally. Replayed the seven Den commits through `195d134` on `0b6c907`, merged `d178fef` without conflicts and compared all packages and the lockfile with the candidate. No differences were found. Installation, build, checks, 976 workspace tests and Knip finished within 58 seconds including worktree setup (04:22:25–04:23:23 UTC). The PDS entry digest matched both builds. The run used a warm dependency cache. It does not predict merge time for the next release.

The workspace includes a five-case spaces comparison with the reference server. Full independent repository migration, browser interoperability and multi-account isolation still need separate test coverage. Keep trial data, deployments and credentials outside the public repository. See [the fork log](../../FORK.md) for the source and changes.

Run the comparison again on each upstream release. Use an isolated branch, record conflicts, compare the resulting packages and run the full suite. Record time from starting the merge through green tests, including resolutions. Block promotion if it exceeds one working day.

## Buildout merge authority · 2026-12-21 UTC

Use the [fork rules](../../FORK.md#rules-for-this-fork) for every Den change. Codex can merge its own checked PRs under the owner's standing approval only during the initial Dwelling buildout. After completion each merge needs fresh owner approval. Neither permission authorizes publishing packages or deploying an installation.

[PR 8](https://github.com/coywolf-llc/den/pull/8) stopped a failed subscription before its cursor could advance again and capped queued messages. GitHub Actions passed [test](https://github.com/coywolf-llc/den/actions/runs/50864007810/job/156993103670) and [e2e](https://github.com/coywolf-llc/den/actions/runs/50864007812/job/156993103268) on `2eb7c005ee6365df4c40adc74883ed5df2d4bc57`. The merge at 18:02:33 UTC was `aa24143665b31e993be44420c839d63855f9f096`, 21 commits ahead of `758b7bd8b8df0791cbfca164e264b5eed9822e53` (PDS 0.20.2). Rebuilding that code with Node 26.15.1, pnpm 11.24.0 and the unchanged lockfile produced PDS entry SHA-256 `8652a8e87b1a85bf7837fdf1e4209fc8a7bdc0f4a45466ef969299e1f8d5cad2`. This records Den maintenance only.

## Account isolation and change control · 2026-12-21 UTC

Before integration, inventory all server and OAuth provider module variables for each pin. Remove account defaults and shared mutable account state from the production entry point. Supply the selected member and key generation per request and check the persistent owner at the object boundary. Keep relay deadlines with the account. A host-specific timer in one isolate is only an intermediate fix.

Test two synthetic members in one isolate with alternating and concurrent repository signatures, service tokens, grants, cache refreshes, relay checks and proxy calls. Repeat across key changes, revocation, retries and restarts. Verify each member independently. Retain the failure cases as regressions. Record [the required PR and checks](../../FORK.md#rules-for-this-fork) with each change. Keep all integration evidence outside this repository.

## Sign-in and service requests · 2026-12-21 UTC

The candidate at `8067bd7` is 11 commits ahead of `758b7bd`. Its PDS entry has SHA-256 `f1a29d6083590ebe95254519e1ed42b51cb0eb458dd1b7ea6af5d0ffab22797f`. The lockfile is unchanged. The workspace build, package checks, 981 tests and Knip passed locally. A separate `tsc --noEmit -p test/tsconfig.json` under `packages/pds` reported the same 46 diagnostics as the source comparison at `dc0c9b9` when matched by file, code and message. Track those separately from the package checks.

Tests use synthetic clients. They cover the issuer's revocation endpoint, anonymous and authenticated service requests, redirect handling, concurrent decisions in both stores and interruption during code persistence. A custom OAuth store must implement atomic `consumePAR` before adopting this version. Confirm sign-in and sign-out with an independent client before release.

## Repository comparison · 2026-12-21 UTC

The required workspace tests now run [one sequence](../../test/repository-contract.ts) against the local reference PDS and the Workers fixture. Both must produce the same pinned content IDs for three post versions and a one-pixel image. Each must reject stale edits, deletions and batches without changing its head or record, then accept the current batch, list the post, return the exact image bytes and honor the final delete. Account-specific URIs and commit IDs are checked separately. The four content IDs came from the reference run. Review any change to them against an independent reference run.

The build, package checks, 983 tests and Knip passed locally. This covers public records and image retrieval with synthetic accounts. Full signed archive exchange, browser authorization, stream admission and account isolation still need separate evidence. No production, hosted indexing or billing result follows from this comparison.

## Permission refresh · 2026-12-21 UTC

Concurrent requests for the same public permission definition can share one verified network lookup. Each requesting account needs its own completed cache write. The [regression test](../../packages/pds/test/permission-refresh.test.ts) failed on the parent `015ae83` because the second stale cache did not refresh. The new resolver groups writes by object ID and permission name. A repeated request for the same object shares its in-flight write, and an account that made no request keeps its own value. Additional tests cover different permission names, a failed lookup, a missing definition, retry and a warm cache hit. No migration or configuration change is required.

With this correction the branch is 19 commits ahead of `758b7bd8b8df0791cbfca164e264b5eed9822e53` (PDS 0.20.2). Node 26.15.1 and pnpm 11.24.0 produced PDS entry SHA-256 `d2827f94636f8455823044f4d7c9a553dbc91c87a1b4930652b436caa01c52d7`. The lockfile is unchanged. The workspace build, package checks, 986 tests and Knip passed locally. A separate test-project type check still reports 45 of the 46 diagnostics on the parent, with no new diagnostics. The resolver now takes the permission name type directly.

## First relay draft · 2026-12-21 UTC

The previous two timestamps were shared by every host in an isolate. A write on one host delayed the subscriber check for another, even when only the first had a subscriber. Use the configured PDS hostname for both deadlines. Check the subscriber list at most once per five minutes and request a crawl at most once per hour per host in the same isolate. Remove expired entries when a new host writes. These are in-memory limits. They reset on a cold start and do not coordinate independent isolates.

Both new [relay cases](../../packages/pds/test/relay.test.ts) failed against `17db69f` and passed with this change. They cover concurrent hosts, the five-minute and hourly boundaries and a host with a subscriber next to one without. Requests used a mock transport. Actual relay admission requires separate observation.

This candidate is 20 commits ahead of `758b7bd8b8df0791cbfca164e264b5eed9822e53` (PDS 0.20.2). Node 26.15.1 and pnpm 11.24.0 produced PDS entry SHA-256 `a5578473c67bd97b758601c6d13a64439a19812985d18867512f0fefffca4792` with the unchanged lockfile. The workspace build, package checks, 988 tests and Knip passed after building the reference suite's native SQLite dependency. The separate test-project type check still reports the same 45 diagnostics.

## Durable relay checks · 2026-12-21 UTC

The first draft in [PR 6](https://github.com/coywolf-llc/den/pull/6) separated hosts in memory. The local comparison still sent a second request at minute 60 after a provider requested a 90-minute pause. The final comparison respects the full pause across an object eviction and a fresh Worker stub.

The account object checks the DID, host and active state before issuing claims. It records the passive check deadline and one claim or deadline per configured relay origin in its own storage. The Worker makes the outbound request with a ten-second timeout and no redirects. It records the result against the unique claim. A normal write never waits on the relay. Each eligible write now adds an object call even if no check is due. Measure that cost before adoption.

Use `retryRelay(env, origin)` only from a trusted Worker job with independent evidence of missed delivery. A live reader may be unrelated. Use the exact configured origin, including scheme and optional port, without a trailing slash. Check delivery again before each retry. Do not expose this function on HTTP routes.

| Result        | Caller action                                                                                                                                                                          |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `requested`   | Check the HTTP status. A null status means a transport failure. Even a successful response leaves receipt unconfirmed. Wait until `nextAt` (Unix milliseconds) before another attempt. |
| `waiting`     | Respect `nextAt`. The first two delays are one minute, then double up to one hour. Provider delays can be longer.                                                                      |
| `pending`     | Another attempt has not completed. Do not resend. A lost completion needs independent reconciliation.                                                                                  |
| Rejected call | Recheck the configured origin, account binding and active state. Treat an unknown remote outcome as unresolved.                                                                        |

The [local tests](../../packages/pds/test/relay-retry.test.ts) use the Workers runtime, a mock relay and controlled time. They cover five separate objects with two origins, eviction with a hibernating reader, concurrent claims, a missing completion, an inactive account and mismatched identities. They do not establish five distinct live hosts, detection of actual relay loss, automated reconciliation after a crash, receipt, indexing or cost. The hook schedules no traffic on its own.

The tested revision is 29 commits ahead of `758b7bd8b8df0791cbfca164e264b5eed9822e53` (PDS 0.20.2). Using Node 26.15.1, pnpm 11.24.0 and the unchanged frozen lockfile, the PDS entry SHA-256 is `234346d738a2de6c985dfd249247d87f6dfd3b2ba76d4c0cf9b1e58cd55bed5c`. The workspace build and checks, 1,005 tests including 18 relay cases, Knip and 34 end-to-end tests passed locally. The separate test-project type check reported 43 existing diagnostics, down from 45. Recheck action results and the final merge before selecting any integration revision.

## Request-scoped service signing · 2026-12-21 UTC

The Worker validates the supplied bindings on each request. It builds Spaces adapters from those bindings only on matching routes. Proxy requests, direct service tokens, callbacks and delegation use the account’s current signing pair. The Worker compares the public key with the imported private key before use and retains neither between requests. A failed import can be retried with corrected bindings. An existing installation with matching keys requires no migration. After changing bindings check the health endpoint and use a test account for a signed request.

Five of the initial six [Worker cases](../../packages/pds/test/request-signing.test.ts) failed on `53fdd33`. All nine final cases pass. They alternate two synthetic accounts in both orders, overlap requests at key import and service delivery, replace a key and independently check signatures, issuers, audiences and methods. They cover a mismatched pair, malformed input, wrong or retired callback credentials, anonymous reads, missing bindings and Spaces delegation. The simulated service stays local. Direct and proxied service requests with the test operator credential complete with account object access disabled.

These checks assume the caller has selected the correct bindings. They do not establish authoritative hostname selection, durable account or Spaces storage isolation, OAuth grant isolation or hosted behavior. Measure the cost of importing the key on each signed request. Keep sharing an installation between accounts out of scope for deployment until the remaining isolation checks pass.

The tested branch is 31 commits ahead of `758b7bd8b8df0791cbfca164e264b5eed9822e53` (PDS 0.20.2). Node 26.15.1 and pnpm 11.24.0 produced PDS entry SHA-256 `aa5dfa35e0904db41b11728ffd26e9858b6461599be2b11a865426b319ea6e88` with the unchanged frozen lockfile. The workspace build and checks, 1,014 tests, Knip and 34 end-to-end tests passed. The separate test-project type check dropped from 43 diagnostics to 37 with no new diagnostics. Standalone proxy and Spaces tests reproduced Workers runtime warnings on the parent and this branch. The new suite ran without those warnings.

## Account-owned permission refresh · 2026-12-21 UTC

The [earlier correction](#permission-refresh--2026-12-21-utc) separated writes by account in a Worker map. Two new [regressions](../../packages/pds/test/permission-refresh.test.ts) failed on `9dc6391`. A slow initial lookup could replace an entry another request had populated in the meantime. Two separate resolvers querying the same name could also share a result.

Only overlapping public lookups for the same resolver instance and NSID now share a promise. Each caller sends its result to its own object. Within that object a synchronous read compares the observed fetch time or cache miss before writing. The first fresh value wins. A later completion sees the winner. A background refresh for a removed stale entry is discarded. Concurrent calls can therefore make more object requests even when they share the public lookup and only one write succeeds. Measure this under load. No schema change is needed.

Seven refresh tests cover separate caches, untouched accounts, independent names and resolvers, a new value during a pending miss, competing stale completions, removal and retry. The timestamp compares public cache entries only. Account authority and token revocation remain separate checks.

The branch is 33 commits ahead of `758b7bd8b8df0791cbfca164e264b5eed9822e53` (PDS 0.20.2). Node 26.15.1 and pnpm 11.24.0 produced PDS entry SHA-256 `6b4f02c053992e7a0b6758c53ca86da5251263c82b81ed35ed4e0c78b52ab900` with the unchanged lockfile. The build, package checks, 1,018 tests, Knip and 34 end-to-end tests passed locally. The separate test-only TypeScript check reported the same 37 diagnostics as the parent.

## Member routing · 2026-12-21 UTC

[The opt-in entry](../../packages/pds/src/account-routing.ts) accepts one resolved member at a time. The embedding Worker owns the directory, retirement rules, credential provisioning and access to the namespace. Use a separate SQLite account namespace for this mode. Never select by claims, request body or forwarded headers.

1. Match exactly one active row for the HTTPS origin, including its issuer hostname, DID, handle, signing and authentication bindings. Add `MEMBER` with a stable unique `id`, `active: true` and positive integer `handleRevision` and `keyGeneration`. Supply a plain bindings object and use `fetchMember(request, row, ctx)` on every request. Do not fall back to the standalone handler. Keep the namespace private.
2. Subclass `AccountDurableObject`. Independently select the active row by matching `ctx.id` to `memberObjectId(row, row.MEMBER.id)`. Require exactly one match before calling `super(ctx, row)`. The [test example](../../packages/pds/test/fixtures/pds-worker/members.ts) uses temporary in-memory bindings. A deployment must protect the directory and resolve current credentials securely.
3. Start on empty objects. The startup barrier checks the object ID and signing pair, then records the public owner in object storage. It refuses unowned data, changes to the ID, host, DID, signing key or generation, and stale or conflicting handle revisions. It allows a handle change at a higher revision. Member mode disables the standalone rename method. A private comparison at request time checks the chosen row against the running object's snapshot. The comparison value stays in memory. Do not log it.
4. Recreate the running object after changing the authoritative handle or credentials. A stale object refuses a changed request snapshot. The caller must always reject retired members and stale directory reads. This change cannot retire existing sockets or move data, rotate signing keys, or isolate Spaces and R2. Keep those bindings out of member mode. Use the same selection for internal relay recovery. Measure the extra object call before using this path under load.

[Ten cases](../../packages/pds/test/member-routing.test.ts) cover interleaved issuers, request validation, mismatched credentials, scheduled recovery, a cold restart, handle revisions, unowned storage, standalone rename refusal, concurrent profile writes and placement. The restart case uses its own member so requests from unrelated tests cannot keep it busy. Concurrent writes and eviction are separate tests here. Repeat them together across a full Worker restart in the consumer trial.

The branch is 35 commits ahead of `758b7bd8b8df0791cbfca164e264b5eed9822e53` (PDS 0.20.2). Node 26.15.1 and pnpm 11.24.0 produced PDS entry SHA-256 `866764a282b148e9c733ff77833f36208f1d1c1606ce1677310c7313ed6a3376` with the unchanged lockfile. The build, package checks, 1,028 tests, Knip and 34 end-to-end tests passed locally. The separate test-only TypeScript check reported the same 37 diagnostics as the parent.

## Member stream shutdown · 2026-12-21 UTC

The account object accepts a new member subscription only when it sees an active repository row immediately before registering the socket. On deactivation the repository announces the inactive state, then starts closing that member’s readers before letting a queued activation proceed. Retrying deactivation sweeps any remaining open readers without emitting a second status event. The existing standalone migration stream keeps its previous behavior.

For hosts using a member directory, stop admitting traffic for the member and call `repo().deactivateAccount()` on the previously verified account object. Keep the exact stable binding available to the object until shutdown finishes. Removing a directory entry alone cannot signal an existing subscription. Check the inactive repository and any remaining readers before removing the mapping. A [closing WebSocket](https://developers.cloudflare.com/durable-objects/api/state/#getwebsockets) can remain listed until its peer responds. A close request does not guarantee that a remote reader processed the last event. Retire sessions and authorization grants separately.

[Local tests](../../packages/pds/test/member-streams.test.ts) cover hibernating readers, a concurrent upgrade, cold inactive admission, explicit reactivation, an interruption after the durable write, a separate member and the standalone path. The eviction case uses a dedicated member so that unrelated tests cannot pin its object. Measure the extra SQL read per upgrade and test real relay delivery independently before deploying.

The change is 37 commits ahead of `758b7bd8b8df0791cbfca164e264b5eed9822e53` (PDS 0.20.2). With Node 26.15.1, pnpm 11.24.0 and the unchanged frozen lockfile, the PDS entry SHA-256 is `c6f06f9391b737a6e11570c1e87c113d706b4213651e04a1661396d9630b62f6`. The build, package checks, 1,032 workspace tests, Knip and 34 end-to-end tests passed locally. The separate test-only TypeScript check matched all 37 parent diagnostics by file, code and message.

## Member grant retirement · 2026-12-22 UTC

A trusted Worker can track a single approval on a directory member. [The private calls](../../packages/pds/src/member-grants.ts) add no browser routes. Keep both packages on the same tested build. They share an optional storage contract for reserving and committing an exchange. The account object upgrades its SQLite tables on initialization. Existing grants have no receipt. A custom store must implement the reservation and atomic commit together to provide this behavior.

1. Select the current member from the trusted directory. Check the returned issuer, state, client, redirect and active app session against the original request. Use the proof key and verifier from private client storage. Never use selectors supplied by a browser.
2. Before exchanging the returned code, call `registerMemberGrant(env, {code, clientId, redirectUri, verifier, dpopJkt})`. Store the returned single-use approval's retirement secret privately with its owner and client. If registration or storage is uncertain, abandon the code and restart consent. Never log or forward the secret. Registration alone cannot issue tokens.
3. Exchange or refresh normally. When the outcome is unknown, stop that client, invalidate its local session and call `retireMemberGrant(env, clientId, receipt)` with the original secret and verified binding. Keep the binding available through cleanup. If interrupted, retry only the retirement. Never retry an ambiguous credential. A new consent needs its own receipt.
4. A result of `pending` means the code was removed, including an in-flight reservation. A result of `tokens` means the token row was removed, even if already revoked. Treat `absent` as no matching row. It cannot establish whether an unknown receipt was ever valid. Retiring a connection cannot recall work already authorized.

Only a digest follows the code into the token row. The account replaces the claimed code and inserts tokens in a single transaction. A conditional update rotates a live pair in place. Retirement removes the source for either operation. No separate history accumulates. The existing expiry cleanup removes the digest with its row. Measure the extra indexed writes and metadata in the host before adoption.

[Eleven tests](../../packages/pds/test/member-grants.test.ts) start with synthetic approved codes. They exercise the real token route, proof checks, competing exchanges, retirement during validation, repeated cleanup, same-key sibling sessions, a second account, eviction, deactivation, expiry and rollback. An early eviction test timed out while RPC references remained live. The token route and test clients now release their storage references. Test a full callback and lost replies in the consuming application separately.

The branch is 39 commits ahead of `758b7bd8b8df0791cbfca164e264b5eed9822e53` (PDS 0.20.2). Node 26.15.1 and pnpm 11.24.0 produced SHA-256 `176f63981885577cf4b108991ba40f09a28e06ca0b7315f22118d5fb3a8a6bb9` for the PDS entry and `20b582ff860aa8d6a9cab4a40374c597d3aafda0c27d1f0ad6a6d324d8c3517e` for the OAuth provider entry with the unchanged lockfile. The build, package checks, 1,043 workspace tests, Knip and 34 end-to-end tests passed locally. The separate test-project type check matched the 37 existing diagnostics by file, code and message.

## Scheduled member reads · 2026-12-23 UTC

The optional [scheduler call](../../packages/pds/src/member-poll.ts) reads one page from the Bluesky AppView. Use it only inside a trusted Worker that owns the signing key and can independently verify the member's current authority. This operation obtains no account object and offers no HTTP endpoint. Existing services, authenticated proxies and external clients keep their normal registration, authorization and object checks.

1. Select one active member from the host directory. Supply `MEMBER`, `DID`, `HANDLE`, `PDS_HOSTNAME`, `SIGNING_KEY` and `SIGNING_KEY_PUBLIC` privately. Keep key material and approval decisions out of jobs, logs and replies.
2. Call `pollMemberAppView(member, page, authorize)` with a trusted grant epoch, either `app.bsky.feed.getTimeline` or `app.bsky.notification.listNotifications` as `method`, and a `limit` from 1 to 100. The epoch is a 1–128 character opaque identifier using ASCII letters, digits, hyphens or underscores. A provider cursor may be 1–2,048 characters. Only notifications accept `repliesOnly: true`.
3. On **every call**, compare the frozen public scope with authoritative, current state. Check the stable ID, active host, DID, verified signing key and generation, handle and revision, permission epoch, AppView audience, method and reply restriction. Return exactly `true` only if every check passes. Refuse stale or uncertain state. The embedding host must invalidate this authority before retirement and fence it across restore. Do not enable this path if only the account object can attest to the member's state.
4. Validate the response status, bound the body and check its schema before use. Each request signs a fresh 60-second assertion and sends a fixed GET. Redirects fail. Handle denials without fallback. A retry needs another checked call. A revocation cannot recall an already authorized request.

[Eight tests](../../packages/pds/test/member-poll.test.ts) check independent signatures, concurrent members, mutable inputs, method and cursor restrictions, key mismatch, revocation and failures. The first seven failed before implementation. All seven then passed. The first type check added five diagnostics for request options and narrow identity types. Correcting those and adding a refusal before key import left exactly the 37 existing test-project diagnostics by file, code and message. A local Worker with no object binding made one verified request to a simulated service. Its output filter initially failed after the successful response. The observed status was 204.

The branch is 41 commits ahead of `758b7bd8b8df0791cbfca164e264b5eed9822e53` (PDS 0.20.2). With Node 26.15.1, pnpm 11.24.0 and the unchanged frozen lockfile, the PDS entry SHA-256 is `307237f629c93fafc4a92532b84c86b1216ec6c6d37888ecbf6bd6de8eb8c3be`. Workspace build, package checks, 1,051 tests and Knip passed locally. Require the GitHub end-to-end run on the proposed revision. No hosted acceptance, CPU or deployment result follows from this comparison.

## Offline XRPC checks · 2026-12-23 UTC

The [missing record key test](../../packages/pds/test/xrpc.test.ts) must address the configured local DID. A literal placeholder previously selected the remote proxy. Require a local missing-parameter response and zero fetch calls.

The [missing service test](../../packages/pds/test/proxy.test.ts) must resolve a synthetic DID successfully before rejecting an absent service. Normalize the fetch argument, which can be a URL object, and allow only the expected document lookup. The previous string comparison let that request reach the network. Both corrections affect tests only.

## Coywolf package names

Build the PDS with `pnpm --filter '@coywolf/den...' build`. The older commands and hashes above describe historical revisions. Keep the upstream remote read-only and review upstream fixes separately. Retain protocol probe identifiers, license notices, original changelogs, and the `pds` operator command. Source directories retain their original names to simplify upstream comparisons.

The standalone generator embeds the local server version during its build. The updater accepts only the Den packages in [its allowlist](../../packages/upgrade-pds/src/packages.ts). See [release preparation](../../RELEASING.md). Before changing a Dwelling pin, update its workspace imports, filters, lockfile and hashes together, then rerun integration checks.

## First Den release preparation

All six public packages start at `0.1.0`. Their `CHANGELOG.md` files contain Den entries only. The original `CHANGELOG.cirrus.md` files retain upstream attribution and version history. Keep new changesets pending for review before publication. A previous source version such as `0.20.2` is not an npm upgrade baseline for Den. Keep consumer pins unchanged until separately tested.

[Release checklist](../../RELEASING.md) — Publication and tagging remain on hold until Dwelling passes all five feasibility gates and the owner approves publication.

The preparation branch is 50 commits ahead of CIRRUS PDS 0.20.2 at `758b7bd8b8df0791cbfca164e264b5eed9822e53`. With Node 26.15.1 and pnpm 11.24.0 the PDS entry SHA-256 is `a2d67428ff1842f2a21819398c75184eaa3b1f7dbee8fe705c5445d1ec02db16` and the OAuth provider entry SHA-256 is `27b29878d7fd2fb77b474239636f4cb2486a753939a95bb8d472dceb908fa0ec`. All six offline npm dry runs reported 0.1.0. The packed generator produced an exact dependency on `@coywolf/den@0.1.0`. Rebuild and verify the final release revision after the hold.

## Repository activation in sync listings

On `eb72607`, [the two-member test](../../packages/pds/test/member-routing.test.ts) deactivated one repository and still saw `active: true` in `com.atproto.sync.listRepos`. Follow the [listRepos schema](https://github.com/bluesky-social/atproto/blob/main/lexicons/com/atproto/sync/listRepos.json). Keep the DID, head and revision. Return `active: false` and `status: "deactivated"` until reactivation. Verify the other member's listing at the same time. The test also checks the inactive status and refusal of the latest commit.

The three sync handlers read the activation flag and head through one [scoped repository reference](https://developers.cloudflare.com/workers/runtime-apis/rpc/lifecycle/) per request. This does not guarantee an atomic snapshot or measure hosted request costs.

The proposed revision is 52 commits ahead of CIRRUS PDS 0.20.2 at `758b7bd8b8df0791cbfca164e264b5eed9822e53`. Node 26.15.1 and pnpm 11.24.0 produced PDS entry SHA-256 `e8f0ced62e2aa6b2b86432b495ebc49860583d38201e583a8fc7268711a2ed84` and OAuth provider entry SHA-256 `27b29878d7fd2fb77b474239636f4cb2486a753939a95bb8d472dceb908fa0ec` with the frozen lockfile. The workspace build, package checks, 1,058 tests, Knip and 34 end-to-end tests passed locally. The separate PDS test project had the same 37 TypeScript diagnostics by file, code and message on both revisions. Consumer pins and publication hold remain unchanged.

## Offline transfer evidence on 185549d

[Two local tests](../../packages/pds/test/transfer-evidence.test.ts) use separate Durable Objects for one synthetic DID. The streamed CAR preserved the head, revision, three records, image reference, reply links and follow. Image bytes moved separately, with an empty destination simulated by clearing only the fixture image from the shared local bucket. The test uses repository and blob APIs, without a hosted transfer or identity switch.

- A truncated retry after a successful inactive import left zero blocks. The engine destroys the prior root before parsing the replacement. A full retry worked from the retained source. A repeat on an active repository was refused.
- Activation was possible with one missing image. Between tracking the uploaded bytes and promoting them, the missing list was empty while the image was still unavailable. The upload handler performs those operations in that order. The CLI's final count alone cannot prove readability. This is a simulated interruption, not a measured provider failure.

These assertions describe observations for review. Revisit them if recovery behavior changes. Keep the source and separate image inventory until destination reads match. No repair or release decision is implied.

## Offline member isolation on 185549d

[Account and bucket tests](../../packages/pds/test/isolation-evidence.test.ts) check 12 identical record keys per account, overlapping reads, deactivation and another account's write, refusal of an inactive selection and restoration of the original head. No record crossed accounts. This models removal from selection with data retained, not durable deletion. Two independent blob stores staged the same bytes under distinct DIDs. Promotion and deletion affected only the selected DID. The member configuration refuses a BLOBS binding, so this does not demonstrate member media integration.

Run from packages/pds after the offline build with pnpm exec vitest run test/{isolation-evidence,transfer-evidence,migration,member-routing,member-grants,member-streams}.test.ts in Bash. All 61 tests passed. Default test slots were reused by other suites during an initial combined run. The evidence tests now allocate dedicated Durable Object IDs without changing existing slot assignments.

## Offline repair of inactive import retries

The transfer test now requires the previous repository to survive a truncated archive, a missing record block and an unrelated DID. Read the incoming tree from its own block map before changing storage. Replace blocks, collection names, blob references and the root in one synchronous Durable Object transaction. An injected index failure rolls back the writes. A subsequent complete replacement succeeds. The two local migration test files passed 33 tests. Hosted resource limits for large archives remain unmeasured.

## Offline verification of migration media

The imported reference index is now scanned by distinct CID, independent of upload metadata. The Worker streams each public object through a digest and compares its raw CID. Staged, missing and mismatched objects remain outstanding. A read error stops the check. A repeated migration upload can replace mismatched bytes. A page can contain zero missing items and still carry a continuation cursor. The CLI requires a destination that reports public CID verification, including on resume. It withholds the success and switch instructions on incomplete transfers.

The scan covers references indexed during import. Existing installations do not retroactively gain references omitted by an older importer. Keep a source inventory for comparison. Repository activation remains a separate lifecycle operation and does not certify completeness. The tests check local object availability, not external delivery, future retention, provider quotas or a consistent snapshot across concurrent changes. Recheck against a stable destination before switching.

## Independent review of the transfer repairs · 2026-12-26 UTC

Reviewed `04d8eef`, `a281a4f`, `04a3d07` and `b0c1645` on `claude/den-transfer-review`, on top of `185549d`. The four commits keep their IDs. The earlier sections stay as written, so the two original observations remain in history.

**Repository replacement (`04a3d07`): sound.** The archive is read from its own blocks, every block hash is checked, and a full walk finds a missing block before storage changes. The account check compares the DID in the archive's commit. It does not verify the commit signature, and the authenticated owner is the only caller. An active repository is refused before the archive is parsed and again inside the storage transaction. Blocks, head, revision, collection names and media references change in one synchronous transaction. The cached repository is dropped only after it commits. Imports, activation, deactivation and resets run one at a time on the account's write queue. Reads are not queued. They ran while an archive was parsed and saw the whole earlier or the whole later repository. A reset stays a separate operation.

One low-severity defect: the staging store copied the parsed block index, and the insert loop parsed every CID again. On a synthetic 22 MiB archive (60,000 records, 76,108 blocks) under Node this cost about 0.8 s of the 2.9 s spent before the first SQL write, and a second index of about 3 MiB. `e44aa8a` removes both.

Memory during an import is the archive itself, a block index of about 11 MiB per 76,000 blocks, and one decoded record at a time. Block bytes are views into the archive, not copies. The local runtime refused an RPC argument of 33 MiB and accepted 31 MiB ([limit](https://developers.cloudflare.com/workers/runtime-apis/rpc/#limitations)), so the handler's 100 MB check cannot be reached. An archive between the two fails with a server error instead of a size message. Not changed here.

**Media verification (`b0c1645`): sound at its core, with four defects.** Only the destination's own public object with the referenced content counts. Staged, missing, deleted, wrong and unreadable objects stay outstanding, and a read error fails the request.

| Defect                                                                                                                                                                                 | Severity | Correction                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------- |
| `pds migrate` found an older Worker only after a reset or an import had changed the destination                                                                                        | Medium   | `30b93de` asks first, with a request that reads no media                                        |
| A repository imported by an earlier version has no index entries for images named by content ID alone (records from before 2023), so verification could pass with those images missing | Medium   | `846779f` completes the index once, on the first status or media check, and records that it did |
| `pds activate` ended with "All set!" and status 0 after the owner or `--yes` overrode a failed media check                                                                             | Low      | `1acc46f` lists the missing count, closes as activated with failed checks and exits 1           |
| `pds status` ended with "All checks passed with warnings." and status 0 for an active account with missing media                                                                       | Low      | `005c4dc` fails that check                                                                      |

**Evidence.** [The review tests](../../packages/pds/test/transfer-review.test.ts) use dedicated member IDs and a second bucket for destination media, so a source copy cannot stand in for a transferred one. They deliver media through the production upload handler and read through the production status and missing-media handlers. Twenty files span two pages, with an empty first page that still carries a cursor. Thirteen deliberate breakages of the guarantees (no hash comparison, no transaction, no page limit, no replacement on retry, no legacy references, kept blocks, kept collections, kept references, borrowed blocks, no DID check, no activation check at all, none in storage, stale cache) each failed at least one test. Removing only the early activation check failed none, because the storage transaction repeats it. The earlier evidence tests kept media in one shared bucket, as their section says.

**Existing installations.** No manual recovery step for an inactive destination: deploy the Worker, run `pds status`, then `pds migrate` if media is missing. An account that was activated with such images missing now reports them. No Den command copies media into an active account, so keep the previous server and the original media. If the Worker is rolled back to an earlier revision and a repository is imported with it, the index is not completed again after the next update. Reset and import again in that case.

**Activation.** The server's activation stays unconditional. It is a lifecycle operation that other clients call, and a media read on every activation would block an account whose source lost a file. The checks belong in the CLI: `pds activate` asks, defaults to no, and no longer reports a finished migration after an override. `pds dashboard` and a direct API call activate without any check. That is an owner decision, not changed here.

**Not changed, for a later decision.** An invalid archive answers with a server error, not `InvalidRepo`, because the handler matches older message texts. `com.atproto.sync.getRepo` streams an inactive repository without the write queue, so an export that overlaps a replacement can mix both. `importedBlobs` still counts upload records, and a third-party client that compares counts or stops at an empty page can be misled. A file the source no longer has keeps the migration incomplete until the owner overrides the check. `checkAccountStatus` walks the repository on every call and answers with an empty status after any error.

**Needs hosted measurement.** CPU time, memory and transaction length for an archive near the RPC limit. Time and storage reads for media verification: each request reads up to 16 whole files, `pds migrate` scans all media up to four times a run, and `pds status` and `pds activate` once each. Behaviour under real storage failures. A full transfer with an identity switch.

The proposed revision is 65 commits ahead of CIRRUS PDS 0.20.2 at `758b7bd8b8df0791cbfca164e264b5eed9822e53`. Node 26.15.1 and pnpm 11.24.0 produced PDS entry SHA-256 `b9f1e1385de2045f0bb016b80e1496908570f41173ca894ec2820d55d96157e7` and OAuth provider entry SHA-256 `27b29878d7fd2fb77b474239636f4cb2486a753939a95bb8d472dceb908fa0ec` with the frozen lockfile. The offline install, workspace build, package checks, 1,085 tests, Knip and 34 end-to-end tests passed locally with outbound network access denied except loopback. The end-to-end setup runs `npm install` in a temporary folder and waits on retries without a network, so set `npm_config_offline=true` to use npm's local cache. Consumer pins and the publication hold remain unchanged.

Merged as [PR 21](https://github.com/coywolf-llc/den/pull/21) at `bf26ba03801fb5b3afd0e1b8f0145c18ec19db98` on 2026-12-26 16:48:29 UTC. Tested head `010875116d87432fc8af0c27a3e5a63d1b0bed15`. GitHub Actions [`test`](https://github.com/coywolf-llc/den/actions/runs/51977537202) and [`e2e`](https://github.com/coywolf-llc/den/actions/runs/51977537194) succeeded on that head. The first `test` run failed at `9d521f3` because a new test compared colored output. `0108751` corrects the test.

## Dashboard activation over missing media · 2026-12-26 UTC

The review above left activation from `pds dashboard` as an owner decision. The owner chose a warning and a question, with the option to continue.

The first `a` now reads imported media with the same check as `pds activate`. If all of it is readable, a second `a` activates, as before. If files are missing on any page, or the check fails, a warning stays above the footer and the dashboard asks "Activate anyway? [y/N]". Only `y` continues, so pressing `a` twice cannot skip the question. Any other key stops, and an unanswered question is withdrawn after 30 seconds. Keys pressed while media is read are ignored. After an override the warning stays on screen and no success mark is shown.

[The dashboard tests](../../packages/pds/test/cli/dashboard.test.ts) run the real command with key presses and read the rendered screen. Six deliberate breakages each failed at least one test. The dashboard still does not check handle resolution or the DID document. A direct call to the server's activation endpoint still runs no check.

The proposed revision is 68 commits ahead of CIRRUS PDS 0.20.2 at `758b7bd8b8df0791cbfca164e264b5eed9822e53`. Node 26.15.1 and pnpm 11.24.0 produced the same PDS and OAuth provider entries as the review above, because only the CLI changed. The offline install, workspace build, package checks, 1,093 tests, Knip and 34 end-to-end tests passed locally with `CI=true` and outbound network access denied except loopback. Consumer pins and the publication hold remain unchanged.

## Fixed OAuth grant lifetime · 2026-12-30 UTC

Set `OAUTH_MAX_GRANT_SECONDS` to a whole number of seconds of at least 3600 in the trusted account configuration. Use the same value on both sides of member confirmation. Standalone and managed issuers use [the same provider factory](../../packages/pds/src/oauth.ts). A direct provider accepts `maxGrantSeconds` and requires an atomic `commitGrant` implementation for fixed grants. The provider rejects invalid settings at construction. The PDS validates the supplied bindings on dispatch and at account startup.

New fixed grants use `issued_at` for first issuance and `refresh_expires_at` for the exclusive end. A version prefix containing a dot on the stored opaque refresh token distinguishes them from rolling grants. Older grants replaced both timestamps at every rotation, so enabling this option requires new authorization for them. No schema change is needed. Keep the full token and timestamps intact in a custom store.

Every successful renewal keeps the earlier of the stored end and first issue plus the configured lifetime. Access also observes a shorter policy immediately. Raising or removing the setting cannot extend a recorded fixed end. With the option off, new grants keep the original rolling 90-day refresh and one-hour access lifetimes. Only an enabled issuer returns `den_grant_expires_at_ms` on both exchanges. This is a Unix timestamp in milliseconds. The remaining access lifetime in `expires_in` rounds down to whole seconds, including zero during the last partial second. At the end, require new consent. A local probe of `@atproto/oauth-client` 0.10.0 confirmed that its schema accepts the extension but `exchangeCode` and `refresh` omit it from their returned token sets. Read it directly from the trusted token response.

The [provider tests](../../packages/oauth-provider/test/grant-lifetime.test.ts) compare rolling response bytes and stored data, advance a fake clock through expiration and block two renewals at the last write. The [member tests](../../packages/pds/test/member-grants.test.ts) exercise DPoP, eviction, lost results, retirement and two different limits. The following temporary source changes each failed the named assertion and were removed.

| Planted fault                                | Failing test                                                               |
| -------------------------------------------- | -------------------------------------------------------------------------- |
| Add a minute at rotation                     | persists the first issue time and never slides the end on rotation         |
| Return the end only at issue                 | returns the absolute end on renewal and only whole remaining seconds       |
| Fall back to rolling renewal at expiry       | refuses renewal at the exclusive end and afterwards                        |
| Accept renewal 1 ms past a shorter limit     | refuses renewal at the exclusive end and afterwards                        |
| Trust a stale access expiry beyond the grant | refuses access at and past the end even with a stale store result          |
| Refuse access only at the exact end          | refuses access at and past the end even with a stale store result          |
| Recalculate from a raised setting alone      | keeps a shortened end when the setting is raised between two renewals      |
| Skip the final revocation check              | allows only one simultaneous replacement and cannot repeat a lost answer   |
| Change the end on SQLite reload              | retains the first end after object eviction between renewals               |
| Apply one member's limit to both             | keeps the second member connected at the first member's end                |
| Emit a null extension in rolling mode        | preserves the exact rolling response and stored values without the setting |

## Controlled scheduled member reads · 2026-12-30 UTC

Use `pollMemberAppView(member, page, authorize, { transport, signal })` inside the trusted scheduler. Both options are optional. The host supplies the job signal and may control delivery with `transport(request)`. Send the finished GET once, honor `request.signal` and return its response. Keep the transport private and never follow redirects. Den rejects redirect statuses, visible redirect history and visible URL changes. A synthetic response can lack a URL. Den cannot verify where a transport actually sent a request or stop external work that disregards cancellation.

The [scheduler](../../packages/pds/src/member-poll.ts) checks current authority and signs each page independently. Pass the second argument to `authorize` through to any work the check starts. The 12-second limit covers authorization through consumption of the response. Bound and validate the body, cancel it when stopping early and treat interrupted reads as incomplete. A late response is discarded. Existing calls use native fetch and retain the original response. Controlled reads use a stream with cancellation. Whole-body reads use a native stream in workerd because a direct whole-body read of a failing JavaScript stream produced a second unhandled rejection in the local runtime.

The [scheduled read tests](../../packages/pds/test/member-poll.test.ts) use generated keys and local transports. They include a host refusing a seventh send, a late body, a stalled cancellation and a failure during a whole-body read. Each of these temporary faults failed an assertion before restoration.

| Planted fault                                                          | Failing test                                                                       |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Wait only for the transport                                            | ends the wait for missing headers and cancels a late answer                        |
| Disconnect body cancellation                                           | interrupts a stalled body on parent cancellation and timeout                       |
| Extend the timeout by a millisecond                                    | ends authorization that never answers at twelve seconds                            |
| Skip the check before signing                                          | checks cancellation between key import and signature                               |
| Skip the check before sending                                          | checks cancellation after signing and before sending                               |
| Ignore redirect history, then separately ignore a changed response URL | rejects redirects and other response addresses and cancels their bodies            |
| Reuse a signature across pages                                         | passes only a finished request and signs every authorized page afresh              |
| Leave the deadline timer running                                       | clears the timer and parent listener on completion, refusal, error and early close |

## Offline verification of both corrections · 2026-12-30 UTC

The pre-merge comparison used base `328beb7`, 69 commits ahead of Cirrus PDS 0.20.2 at `758b7bd8b8df0791cbfca164e264b5eed9822e53`. With Node 26.15.1 and pnpm 11.24.0, the OAuth provider entry SHA-256 is `a2192575f69e71a34968db7e63bfadc21eb379d7b664ac3726e0714602b4bfc6` and the PDS entry SHA-256 is `96039b461b4b2def4e03c24cc4e9beb3a4831778c694802bbc63883db91d8bd2`.

The workspace build, package checks, 177 provider tests, 522 PDS unit tests, 172 PDS CLI tests and Knip passed with outbound connections restricted to loopback. Separate TypeScript checks of PDS source and tests still report 8 and 44 diagnostics respectively. Both lists matched the base source by file, code and message with the same installed dependencies and workspace declarations. End-to-end tests, live service behavior and deployment remain unverified.

[PR 23](https://github.com/coywolf-llc/den/pull/23) merged the fixed OAuth grant lifetime and controlled scheduled member reads at `2966c09bb03b20a038280cc3988f3b4d4c957fa6` on 2026-12-30 01:08:53 UTC. GitHub Actions [test](https://github.com/coywolf-llc/den/actions/runs/52651250059) and [e2e](https://github.com/coywolf-llc/den/actions/runs/52651249941) both passed on tested head `289eef0506c90fefe68d5090ba2aae6bf14bb6bf`. The owner supplied the check record. Local Git confirmed that the head is the merge's second parent and both trees are `4c7487f32c625b2c73c3ba3758a29eae7c797bd5`.

## Narrow OAuth service permissions · 2026-12-30 UTC

Merged in [PR 24](https://github.com/coywolf-llc/den/pull/24). The [member grant tests](../../packages/pds/test/member-grants.test.ts) start with separate approved codes. Each uses real DPoP proofs, issuance, rotation, proxy calls, service signatures and private retirement. The approved reads are `app.bsky.notification.listNotifications` and `app.bsky.feed.getTimeline` at `did:web:api.bsky.app#bsky_appview`, and `chat.bsky.convo.getLog` and `chat.bsky.convo.getConvoAvailability` at `did:web:api.bsky.chat#bsky_chat`. Encode the fragment separator as `%23` inside the RPC scope. Pass the bare DID and the exact method to `com.atproto.server.getServiceAuth`.

All eight cases failed on the original signing handler. Each grant returned 200 instead of 403 for a different method, different audience, wrong service fragment, write, wildcard or missing method, and 200 instead of 401 on retirement during signing. The proxy and record write checks refused the tested neighbors. The [signing handler](../../packages/pds/src/xrpc/server.ts) now checks the RPC permission and re-reads the verified grant before releasing the signature. A service token already released cannot be recalled by retiring the grant.

## Controlled member proxy traffic · 2026-12-30 UTC

Merged in [PR 24](https://github.com/coywolf-llc/den/pull/24). For each approved operation pass `fetchMember(request, { ...member, PROXY: { transport, signal } }, ctx)`. Keep route admission, member selection, the request budget and parent cancellation in trusted Worker code. The host must approve every destination, method and request before sending. Charge DID and feed lookups separately. Send the finished request unchanged once with its signal and manual redirects. Throw before sending to refuse. Keep the transport independent of all client input. A signal alone uses native fetch.

The [proxy](../../packages/pds/src/xrpc-proxy.ts) checks controlled credentials before remote resolution and rechecks the grant after waits. Each controlled OAuth response chunk adds an account lookup before release. A retired grant interrupts the stream. Discard partial results and measure the object-call cost before adoption. It uses an uncached resolver so no background request escapes the budget. A refused lookup ends the operation. Native callers retain resolution before verification and the existing feed fallback. The shared [deadline and stream handling](../../packages/pds/src/outbound.ts) gives the controlled proxy 12 seconds from proxy dispatch through body consumption. The resolver still limits DID documents to 20 KiB. A stalled DID stream and a whole-body read through CORS each produced an extra unhandled rejection in local workerd. Finish the bounded DID read before resolver transforms and restore the native whole-body adapter after the middleware rebuilds a response.

Bound the service response as you read it and cancel on early exit. The proxy streams ordinary bodies without a general byte cap. Den refuses visible address changes and redirects, allowing the existing 304 response. Synthetic responses can lack a URL. Only the host can enforce actual network routing, prevent hidden retries and stop work outside Den.

## Controlled relay traffic · 2026-12-30 UTC

Merged in [PR 24](https://github.com/coywolf-llc/den/pull/24). Keep configured origins in `RELAYS`. Pass a fresh `{ ...member, RELAY: { transport, signal, track } }` to `fetchMember` for writes and to `retryRelay` for private recovery. Each option is optional. Use the same one-request transport contract and parent signal. Register passive work with `track(work)` and await the collected promises before closing the host job. Each resolves to per-origin outcomes, or rejects on a failed claim lookup. Successful writes keep their nonblocking behavior. Recovery returns the outcome directly.

The [relay](../../packages/pds/src/relay.ts) retains its ten-second network limit, account and origin claims, five-minute passive check, hourly write delay, retry backoff and longer provider deadlines. A refused, cancelled or failed controlled send without usable headers yields `deferred` with `nextAt` and consumes a scheduling slot. The host counts actual sends. Cancellation alone cannot prove whether a remote request arrived. A received HTTP status, including a provider rejection, is a request result. Without controls a transport failure still reports `requested` with null status. Check delivery independently before retrying. A pending claim, rejected completion or passive `unresolved` result needs independent reconciliation. A lost completion does not authorize a retry after eviction.

## Offline verification of permissions, proxy and relay · 2026-12-30 UTC

The local base `2966c09bb03b20a038280cc3988f3b4d4c957fa6` is 73 commits ahead of Cirrus PDS 0.20.2 at `758b7bd8b8df0791cbfca164e264b5eed9822e53`. With Node 26.15.1 and pnpm 11.24.0 the uncommitted PDS entry SHA-256 is `d615b73f45cff6790279b6b73d501e0347c97e21a42e5f64920308d940b65805`. The OAuth provider entry SHA-256 remains `a2192575f69e71a34968db7e63bfadc21eb379d7b664ac3726e0714602b4bfc6`.

Apply the permissions correction first, then the proxy with the shared outbound helper, then the relay. In-memory comparisons against the original modules passed 63 focused tests with the original proxy and relay and 91 with the original relay. The workspace build, package checks, 177 provider tests, 559 PDS unit tests, 172 CLI tests and Knip exited 0 with external connections blocked. The separate PDS source and test TypeScript checks exited 2. Their 8 and 44 diagnostics matched the base by file, code and message. Both full unit runs logged 51 workerd exceptions and one RPC disposal warning. The base passed all 522 original unit tests. No end-to-end run, real provider, registered chat eligibility, hosted relay admission or event delivery was verified for these corrections.

Each temporary source fault below failed the named assertion with exit 1 and was removed. The tests are in [member grants](../../packages/pds/test/member-grants.test.ts), [controlled proxy](../../packages/pds/test/controlled-proxy.test.ts) and [controlled relay](../../packages/pds/test/controlled-relay.test.ts). The proxy comparison uses populated synthetic pages, generated keys and local transports.

| Fault                                                                  | Failing test or assertion                                                                                                                          |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Treat timeline as notifications                                        | listNotifications permits only the approved read through issue, renewal and retirement                                                             |
| Replace another audience with the chat audience                        | getLog permits only the approved read through issue, renewal and retirement                                                                        |
| Release a signature after retirement                                   | getLog withholds a signature if the grant retires during signing                                                                                   |
| Accept an invalid credential at the second member                      | getConvoAvailability permits only the approved read through issue, renewal and retirement                                                          |
| Select a transport from the client request                             | ignores a client transport and binds each signed request to its host budget                                                                        |
| Accept a different response URL                                        | refuses redirects and a changed response address and cancels the body · cancels unread bodies and refuses a changed address or a redirect          |
| Change the outgoing method                                             | puts DID resolution and the HTTPS service under one budget                                                                                         |
| Continue after a refused lookup                                        | never falls back after a denied feed lookup or a refused send                                                                                      |
| Skip cancellation after key import                                     | checks cancellation before signing                                                                                                                 |
| Skip the last grant and cancellation checks                            | checks cancellation after signing before send · both populated page comparisons counted an extra call                                              |
| Release a chunk without rechecking the grant                           | withholds a delayed body chunk after grant retirement                                                                                              |
| Disconnect stream cancellation                                         | interrupts a stalled body and clears the deadline and listener                                                                                     |
| Leave the timer running                                                | clears the timer after normal completion, early close and refusal · relay refusal left four timers                                                 |
| Count refused or cancelled work as requested                           | defers a refused request without reporting a send or permitting an immediate retry · honors cancellation before send and retains the passive delay |
| Ignore a pending claim                                                 | does not send a second crawl during a concurrent run · keeps a lost completion pending after eviction                                              |
| Ignore the provider delay, then separately accept an obsolete claim ID | does not send a second crawl during a concurrent run                                                                                               |
| Reuse one member's transport for the other                             | uses only the selected member's budget even when another member refuses                                                                            |

[PR 24](https://github.com/coywolf-llc/den/pull/24) merged narrow OAuth service permissions, controlled member proxy traffic and controlled relay traffic at `ecf8bb677a19abfcf3ab385048273a4101f9f284` on 2026-12-30 01:41:48 UTC. GitHub Actions [test](https://github.com/coywolf-llc/den/actions/runs/52656329291) and [e2e](https://github.com/coywolf-llc/den/actions/runs/52656329336) both passed on tested head `0d1d5da856be5e07dd98ef880a2d0c9b0d03dfdd`. The owner supplied the check record. Local Git confirmed that the tested head is the second parent and both trees are `822927c5633be45e22884e70b5e6686c570331cd`.

## Private managed picture storage and upload · 2026-12-30 UTC

[PR 25](https://github.com/coywolf-llc/den/pull/25) merged private managed picture storage and upload at `6912edf016fc0ed4ed3e8793fc9b92a6e9a1ca02` on 2026-12-30 02:49:47 UTC. GitHub Actions [test](https://github.com/coywolf-llc/den/actions/runs/52665616585) and [e2e](https://github.com/coywolf-llc/den/actions/runs/52665616577) both passed on tested head `64341474fb15cbec7306e11a9af5b3b395e94bdf`.

Steps 3a–3c form one opt-in feature with one [owner changeset](../../.changeset/den-member-media.md). The changeset includes the configuration and host instructions. The base is `ecf8bb677a19abfcf3ab385048273a4101f9f284`, 78 commits ahead of Cirrus PDS 0.20.2 at `758b7bd8b8df0791cbfca164e264b5eed9822e53`. The locally built PDS entry SHA-256 is `69541e7bbff05920a66f3012d06bf44ab762c9fa08e23e44a6b759775945883b` with Node 26.15.1 and pnpm 11.24.0.

### Files and contract

All code paths below are relative to `packages/pds/`.

| Area                                           | Files                                                                                                                         |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Configuration, placement and private RPC       | `src/account-routing.ts`, `src/account-do.ts`, `src/index.ts`, `src/member-media-storage.ts`                                  |
| Upload, grant checks and collection            | `src/middleware/auth.ts`, `src/member-media.ts`, `src/member-picture.ts`, `src/member-media-store.ts`                         |
| Publication block and repository state         | `src/validation.ts`, `src/repo/engine.ts`, `src/repo/facet.ts`, `src/repo/storage.ts`, `src/xrpc/repo.ts`, `src/xrpc/sync.ts` |
| Regression tests and generated member fixtures | `test/member-media.test.ts`, `test/fixtures/pds-worker/members.ts`, `test/member-approval.ts`                                 |
| Repository documents                           | `FORK.md`, `plans/in-progress/den-maintenance.md`, `.changeset/den-member-media.md`                                           |

**Placement.** The host independently resolves `MemberEnv.MEDIA` on each side. Den derives the opaque prefix from the selected account object's ID. There is no configurable prefix to share. The proof binds the owner, storage namespace, policy version, approved OAuth client and every limit. Permanent placement survives restart. An older writer may drop the placement from a handle update, so the ledger also checks the namespace. Den can compare a trusted namespace label and adapter ownership. Only the host can ensure a label continues to identify the same physical bucket.

**Approval and cost.** The host supplies a trusted per-request `MEDIA_APPROVAL` with the approved raw CID and one stable intent per draft attachment. Require a registered live grant for this member, DPoP key and approved client. Both `blob:image/*` and `blob?accept=image%2Fpng` are examples of explicit permissions. The granted type must cover the actual bytes. Static, session, service and `transition:generic` credentials alone cannot upload.

The account checks the grant and active repository before reading the body, in the reservation transaction after the complete body, and in the settlement transaction after storage. A missing copy requires one extra check before writing. Chunk processing uses only local checks for cancellation and byte limits. A rejected response never includes a reference. Disposing the OAuth store after verification fixed a reproducible eviction timeout.

**Bytes.** The Worker bounds the stream before copying each chunk. The bytes determine the type. Den checks dimensions, frame and segment structure, PNG checksums and permitted metadata. These checks do not decode the full raster or prove the entropy data decodes.

Some valid pictures fail these checks, including output from a browser canvas. The host must strip unsupported metadata or re-encode before hashing and approving the bytes.

- Use single-scan baseline JPEG. Den refuses progressive JPEG and files containing restart markers, EXIF, ICC profiles, comments or embedded thumbnails.
- Use non-interlaced PNG. Den refuses interlacing, text, `tRNS` transparency, gamma information (`gAMA`), compressed profiles (`iCCP`) and camera metadata (`eXIf`). Only `sRGB` and `pHYs` are permitted as optional metadata before the image data. Use an alpha channel to preserve transparency.

The 67-byte test PNG returns this response.

```json
{
	"blob": {
		"$type": "blob",
		"ref": {
			"$link": "bafkreihkusuu5iya4djmo5mwrs7ef4fvwuoov7plople5hx535wu5caimu"
		},
		"mimeType": "image/png",
		"size": 67
	}
}
```

**Reservations and retries.** One synchronous transaction charges bytes and count and writes the file and stage before a conditional PUT to a new incarnation. Changing the CID of a retained intent conflicts. Separate draft attachments can stage the same member file independently. Lowering the quota prevents new charges and preserves existing files.

After a timeout, storage error or lost answer, send the same bytes and intent with fresh proof. The Worker first reads the exact incarnation and verifies size and CID. Only a definite absence permits a repeat PUT. Before that PUT the account rechecks the grant, stage limit, incarnation and writer slot. The original create-only condition still applies. If another PUT won the race, the Worker verifies that copy by reading it again. A read error or corrupt copy cannot authorize a rewrite. Retries never charge twice.

**Write deadline.** The account stores an indexed `writeUntil` timestamp for each file. Another picture may start once the writer settles or its ten-second upload deadline plus five seconds of margin elapse. Time alone never clears the charge or stage. A late PUT cannot replace the winner.

**Collection.** Schedule `collectMemberMedia` for one member per call. Each ten-second turn removes at most `collectionLimit` expired stages and considers at most that many files. At 24 hours a stage stops counting toward `maxStages`, even before housekeeping runs. It protects its file until removed. Retrying an expired intent needs a free stage. Files get 48 additional hours after expiry. An abandoned `writing` row keeps its stage through that grace period.

Collection uses only account tables. It checks current head, index phase, activity, protection, references, remaining stages, deadline and incarnation when claiming a due `ready` or abandoned `writing` file. Inventory errors abort the transaction. There is no bucket GET. A missing or damaged object can be collected. An exact delete succeeds even when the key is absent. Only confirmation releases bytes and count. A failed or unconfirmed delete stays charged and cannot be reattached. Check the returned `failed` count and retry collection. R2 calls can outlive the caller's deadline.

**Differences from the initial plan.** The host chooses its quotas. No per-member allowance is built in. There is no backfill, cursor or repair phase. A new repository can stage immediately. Existing heads, imports, resets and older writers stay closed. The trigger also catches same-head updates. Only picture-free native commits preserve a ready index. `sealed` is reserved for verified private import. No promotion, file origin, retrieval budget, reference publication or public inventory is enabled. The public read path returns an empty 404 for files and an empty CID list for the selected member. Managed publication currently returns `MediaPublicationClosed` even with validation disabled.

### Review corrections

- `src/member-media.ts`, `src/member-media-storage.ts` and `src/member-media-store.ts` handle definite absence, late writes and retries, limit the writer window, and collect abandoned files without reading their bodies. The store also counts live stages and accepts both explicit scope forms.
- `test/member-media.test.ts` and `test/fixtures/pds-worker/members.ts` cover these changes. A 2,000,000-byte PNG sent in 4,096-byte chunks took 500 account calls on upload and 992 on retry before the fix. Each now takes eight, including routing, OAuth and the three grant checks. The retry also reads the stored copy in 4,096-byte chunks.
- `src/validation.ts` retains the original two-line `app.bsky.graph.listitem` entry. The owner changeset and this plan explain which valid images must be converted.

### Follow-up

Steps 4a and 4b are covered in [publication and withdrawal](#publication-and-withdrawal-of-managed-pictures--2026-12-30-utc) below. The private upload restrictions above describe PR 25 as merged. Step 4c still owns import, seal and recovery.

### Local verification and planted faults

The review checks ran serially with `CI=true npm_config_offline=true pnpm_config_workspace_concurrency=1 VITEST_MAX_WORKERS=1 WRANGLER_SEND_METRICS=false`. The local sandbox denied external connections and allowed loopback for workerd. The first build before review had used the npm workspace setting and ran package builds concurrently. The pnpm setting reported 1 for the repeat runs.

| Check                                                                                           | Exit | Result                                                        |
| ----------------------------------------------------------------------------------------------- | ---: | ------------------------------------------------------------- |
| `pnpm build`                                                                                    |    0 | Eight workspace packages                                      |
| `pnpm check`                                                                                    |    0 | Package validation                                            |
| `pnpm --dir packages/oauth-provider exec vitest run --maxWorkers=1`                             |    0 | 177 tests                                                     |
| `pnpm --dir packages/pds exec vitest run --maxWorkers=1`                                        |    0 | 602 tests including 43 managed media cases                    |
| `pnpm --dir packages/pds exec vitest run --config vitest.config.cli.ts --maxWorkers=1`          |    0 | 172 tests                                                     |
| `pnpm --dir packages/pds exec vitest run test/member-media.test.ts --maxWorkers=1`              |    0 | 43 tests                                                      |
| `pnpm knip`                                                                                     |    0 | Existing Vite ignore hint and Node deprecation warning        |
| `pnpm exec prettier --check` with all 20 paths in the file table                                |    1 | Only the pre-existing line break at `app.bsky.graph.listitem` |
| `pnpm exec prettier --check` with the other 19 files                                            |    0 | All passed                                                    |
| `pnpm exec prettier --check --range-start 255 --range-end 314 packages/pds/src/validation.ts`   |    0 | Changed import                                                |
| `pnpm exec prettier --check --range-start 6942 --range-end 7789 packages/pds/src/validation.ts` |    0 | Added helpers                                                 |
| `git diff --check`                                                                              |    0 | No whitespace errors                                          |
| `pnpm --dir packages/pds exec tsc --noEmit --pretty false`                                      |    2 | 8 existing diagnostics                                        |
| `pnpm --dir packages/pds exec tsc --noEmit -p test --pretty false`                              |    2 | 44 existing diagnostics                                       |
| TypeScript compiler API comparison against base files from Git in memory                        |    0 | Both lists identical by file, code and message                |
| `shasum -a 256 packages/pds/dist/index.js`                                                      |    0 | Digest above                                                  |

The full PDS run logged 56 workerd exceptions and one RPC disposal warning, as in the first report. The focused file deliberately caused four private publication refusals and one failed SQL inventory read. It also logged the disposal warning. Vitest reported no unhandled errors. No browser, end-to-end suite, live bucket, remote client, deployment or hosted restart was exercised.

Before the production corrections, the expanded focused suite exited 1 with 13 failed assertions and 28 passes. Two further regression cases brought the final count to 43. Separate assertions compared the `listitem` entry with `git show HEAD:packages/pds/src/validation.ts` and checked both documents for the refused formats and host instructions. Each exited 1 before its correction and 0 afterward. Comparing full Prettier output with the source confirmed that the original line break accounts for the entire formatting difference.

All 57 planted faults below were applied separately to production source. Each named [test](../../packages/pds/test/member-media.test.ts) failed an assertion with exit 1 under the focused command plus `-t` and a matching title substring. The original contents were restored and checked after every run. Multiple faults in a row were separate runs.

| Planted fault                                                                                                                      | Failing test                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Relabel an exchanged adapter                                                                                                       | rejects an exchanged adapter before dispatch                                      |
| Allow a duplicate owner prefix                                                                                                     | refuses a duplicate prefix even if both directory rows agree                      |
| Omit policy and limits from proof                                                                                                  | compares every host limit and placement in the independent proof                  |
| Accept a changed namespace on restart · Accept a changed DID on restart                                                            | pins the owner and namespace on restart                                           |
| Share one prefix                                                                                                                   | charges two owners separately for identical bytes under different prefixes        |
| Allow an unregistered grant · Allow a generic permission · Admit another registered client                                         | requires a registered grant and an explicit blob permission                       |
| Trust the declared type · Ignore the approved digest                                                                               | uses the actual picture type even under a forged image header                     |
| Skip PNG pixel limit                                                                                                               | rejects malformed frames, metadata, excessive dimensions and ambiguous containers |
| Check each chunk against the full allowance                                                                                        | stops an oversized stream before buffering the tail                               |
| Skip the grant check at reservation                                                                                                | checks retirement at the end of the body before reserving or writing              |
| Release the reference after retirement                                                                                             | withholds the reference on revocation during PUT                                  |
| Release the reference at expiry                                                                                                    | withholds the reference at the exclusive grant end during PUT                     |
| Reject a lost response retry · Charge again on reuse                                                                               | reuses a verified reservation after a lost answer and a duplicate retry           |
| Discard an unsettled reservation on restart · Ignore a failed GET and try another PUT                                              | retries an absent PUT on the same incarnation after a storage error and eviction  |
| Collect an abandoned stage during grace · Exclude abandoned writes from collection                                                 | collects a never-written file only after grace and confirmed deletion             |
| Mark a writer ready before PUT                                                                                                     | charges before a late PUT and protects the writer during grace                    |
| Allow an extra object                                                                                                              | admits one of two uploads racing for the last object and isolates exhaustion      |
| Ignore charged bytes                                                                                                               | applies the byte ceiling independently of the object count                        |
| Deny reuse after lowering the quota                                                                                                | keeps existing files when the allowance drops below usage after eviction          |
| Accept the missing option                                                                                                          | fails closed on missing media configuration after files exist                     |
| Disregard the collection limit · Eliminate grace                                                                                   | expires one stage and collects at most one settled file after grace               |
| Return an empty inventory on SQL failure                                                                                           | never authorizes a delete after a failed inventory read                           |
| Treat failed deletion as confirmed                                                                                                 | keeps the charge until a failed delete is confirmed on retry                      |
| Omit reference checks                                                                                                              | keeps a renewed draft and rechecks references before deletion                     |
| Keep media ready after an older write                                                                                              | preserves charges and stops collection after an older writer changes the head     |
| Allow private create · Allow private put · Allow private batch update · Fall through to ordinary file lookup · List a staged entry | refuses references on all public and private write paths and serves no files      |
| Allow a picture import                                                                                                             | rejects a picture import before replacing the destination                         |
| Require managed grants without the option · Reject standalone uploads                                                              | keeps standalone staging and an unconfigured member unchanged                     |
| Trust a corrupted retry · Allow an extra live stage                                                                                | checks the retry bytes before renewing and enforces the stage count               |
| Keep old writers busy forever · Release the writer at the deadline without margin                                                  | admits another picture once the write deadline and margin have passed             |
| Read bytes before deletion                                                                                                         | collects missing and damaged files without reading either object                  |
| Send the retry unconditionally                                                                                                     | verifies a timed-out PUT arriving before its retry                                |
| Skip the absent-file rewrite                                                                                                       | verifies a timed-out PUT arriving after its retry                                 |
| Accept a lost condition without verification                                                                                       | does not certify different bytes on a lost PUT condition                          |
| Skip the grant check after a miss                                                                                                  | refuses a repair if the grant retired during the missing-object read              |
| Do not renew the retry window                                                                                                      | protects an active retry at collection time and renews its write window           |
| Allow a deleted incarnation to be written                                                                                          | does not recreate a collected incarnation after a delayed missing-object read     |
| Leave the write slot active at settlement                                                                                          | releases the writer slot when an upload settles                                   |
| Count expired stages · Allow an expired intent to bypass the cap                                                                   | admits new stages at expiry without first running collection                      |
| Drop query-form blob permissions                                                                                                   | checks both forms of blob permission without widening the grant                   |
| Add an extra grant RPC                                                                                                             | uses eight remote calls for a 2 MB upload and again on a 4 KB chunk retry         |

## Publication and withdrawal of managed pictures · 2026-12-30 UTC

[PR 26](https://github.com/coywolf-llc/den/pull/26) merged atomic publication, public reads and withdrawal of managed pictures at `cf0072383cfa15342a3be54fed215a5657f41f3b` on 2026-12-30 03:26:40 UTC. GitHub Actions [test](https://github.com/coywolf-llc/den/actions/runs/52670546507/job/163000522635) and [e2e](https://github.com/coywolf-llc/den/actions/runs/52670546519/job/163000522688) both passed on tested head `e8428fc906056184e635bd24731309465cb378e9`.

Steps 4a and 4b were built on PR 25 at `6912edf016fc0ed4ed3e8793fc9b92a6e9a1ca02`, 80 commits after the Cirrus PDS 0.20.2 base `758b7bd8b8df0791cbfca164e264b5eed9822e53`. Node 26.15.1 and pnpm 11.24.0 produced a local PDS entry with SHA-256 `3490fd6ac0041956f00bde08aeb12db487baa90341d53ac037e9bfbf99caf3d1`.

### Files in this change

Paths in the first five rows are relative to `packages/pds/`.

| Area                                        | Files                                                                                                                        |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Worker, host and RPC                        | `src/index.ts`, `src/account-routing.ts`, `src/account-do.ts`, `src/member-media.ts`, `src/member-media-storage.ts`          |
| Reference checks, visibility and collection | `src/member-references.ts`, `src/member-publication.ts`, `src/member-media-store.ts`                                         |
| Repository and event transaction            | `src/repo/engine.ts`, `src/repo/facet.ts`, `src/repo/member-write.ts`, `src/repo/sequencer.ts`, `src/repo/storage.ts`        |
| XRPC                                        | `src/xrpc/repo.ts`, `src/xrpc/sync.ts`                                                                                       |
| Tests                                       | `test/member-publish.test.ts`, `test/member-media.test.ts`, `test/member-pictures.ts`, `test/fixtures/pds-worker/members.ts` |
| Owner instructions                          | [Publication](../../.changeset/den-member-publish.md) and [reading](../../.changeset/den-member-read.md)                     |
| Fork records                                | `FORK.md`, `plans/in-progress/den-maintenance.md`                                                                            |

### Contract and decisions

Use a registered DPoP grant from the approved client for every record write on a member with `MEDIA`. Check repo actions for all writes and explicit blob scope for the actual picture types. Private record methods without this proof refuse writes. Members without the option and standalone Den still use the original methods and storage. The compatibility test publishes through both paths, checks standalone promotion and the unconfigured member's empty import index, then deletes the records.

**Records.** Validate the reference before conversion to lex data, even on an unknown collection or with `validate:false`. The supported positions are post images and external thumbnails, including media on a quoted record, actor status external thumbnails, profile avatars and banners, and feed generator and graph list avatars. The installed lexicons cap each at 1,000,000 bytes. An upload can be larger. Den accepts at most four images per post. One record with the same CID twice has one reference. Each row carries the URI, current record CID, blob CID, size, MIME type and visibility.

**Publication.** The account queue checks preconditions and calculates each operation's result in order. Only the final state of each touched path enters the MST, reference rows and event. The account prepares the signed commit and encoded event before changing durable state. A first write uses an in-memory initial commit. For previously private files the Worker verifies the complete size, raw CID and picture type once per distinct final CID. Existing live references need no stage or R2 read. No object is copied. A selected stage belongs to this member and incarnation. Use `MEDIA_INTENTS` to distinguish simultaneous drafts. Den preserves unselected leases and does not guess which of multiple leases to consume.

The single synchronous transaction rechecks explicit activity, the stored head and revision, index generation, registered live grant, file incarnation and stage. It replaces references, consumes stages, changes file eligibility, writes and removes blocks, sets the root, updates collections, inserts the firehose row and stamps the index ready. The cache is invalidated before broadcast and on uncertain completion. An older writer cannot reopen a closed index by stamping the head alone. Deactivation and reactivation advance the generation.

**Retries.** An expired stage on a retained file produces HTTP 400 with this body.

```json
{
	"error": "MediaStageExpired",
	"message": "Managed record write refused"
}
```

Keep the draft, re-upload the approved attachment and retry with fresh proof. A CID without a file row, including one never uploaded or already collected, returns `MediaNotFound`. A repeated explicit-key create conflicts without a second commit. An identical unconditional put returns the current commit. A stale condition still fails. An absent delete changes nothing. For an uncertain reply, compare signed evidence at the stable URI and expected revision before deciding whether to retry. Auto-generated keys cannot identify a retry.

**Public reads.** The host resolves the exact current member before dispatch. Set the same optional `MEDIA.origin` on both sides for redirects. A public CID gets an empty 307 to the isolated origin's `/xrpc/com.atproto.sync.getBlob` with the DID and CID only. Without an origin there is no redirect. Unknown, foreign, staged, withdrawn and inactive pictures get the same empty 404. The listing uses the visible index and returns distinct CIDs in order, 500 per page by default and at most 1,000. The cursor is the last CID, so a transfer can finish while the member keeps posting. It opens nothing for another member. A file published during the listing can sort before the cursor, so compare with the records afterwards. A failed authority, index or file check means unavailable. Never treat it as a successful empty page. The managed endpoints set `Cache-Control: no-store` on success and failure.

On the isolated origin, call `readMemberPicture(member, cid, authorize)` on every request, including reuse of a redirect. Both the host and account check permission around the bounded read. A confirmed denial returns null. A failed read rejects. A successful read returns `{ bytes, mimeType, size }`. The host owns the origin, headers, cache purge, primary directory and rate limits.

**Withdrawal and retention.** Removing one reference leaves the others public, including two identical posts sharing a record block. Removing the last ends public access even with an active draft. A file is eligible only with zero reference and stage rows, after the later of the final reference removal and logical stage expiry plus 48 hours. The claim repeats these conditions and fences the exact incarnation. A lower quota affects new intake only.

There is no suppression list. If a local takedown must take effect before a repository edit or delete succeeds, the host must withhold dispatch and file access under its own policy or deactivate the account. A second live record still authorizes the CID. Reactivation restores access to surviving references. No deletion recalls downloaded copies.

### Measured Worker calls

The [four-picture test](../../packages/pds/test/member-publish.test.ts) counts outgoing account calls and private bucket operations from a fresh DPoP request with passive relay destinations disabled. Upload and any later public retrieval are separate.

| Request                                | Worker to account | Account to Worker verification callbacks | R2 GET | R2 PUT |
| -------------------------------------- | ----------------: | ---------------------------------------: | -----: | -----: |
| Create with four new pictures          |                 6 |                                        1 |      4 |      0 |
| Conditional text edit keeping all four |                 6 |                                        0 |      0 |      0 |
| Conditional delete                     |                 6 |                                        0 |      0 |      0 |

The asserted calls are `confirmMember`, `authStore`, `getTokenByAccess`, `checkAndSaveNonce`, `repo` and `publish`. The Worker performs all verification reads in one callback when given a nonempty batch. The adapter exposes no HEAD or listing operation. The callback count follows from that branch. The test asserts the call sequence, GET count and no additional PUTs after the original four uploads.

### Follow-up · verified private import and recovery

See the [step 4c implementation and recovery drill](#verified-private-import-and-recovery--2026-12-30-utc) for replacements and the [pause and resume checks](#managed-picture-pause-and-resume--2026-12-30-utc) for an unchanged account on the same object.

### Planted faults

For each of the 40 source changes below, run `pnpm --dir packages/pds exec vitest run test/member-publish.test.ts --maxWorkers=1 -t '<filter>'` with the listed filter. Each final fault run exited 1 on the named assertion. The runner restored the original production source after each run and compared its contents. The focused tests were then run without a filter.

The rollback group plants twelve individual SQLite failures with `RAISE(FAIL)` after real writes. Swallowing the error inside the production transaction made all twelve fail on the before-and-after snapshot. An initial shared fixture let one damaged account affect later cases. Each now has an independent account. The first head-only fault exited 0 because the test also changed the generation. Holding the generation constant exposed the missing head comparison. The identical-put test failed before the fix and again with the fix removed.

| Temporary production change                                                    | Filter                           | Failed assertion in test                                                                                                                                                                          |
| ------------------------------------------------------------------------------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Catch the SQLite failure inside the transaction and let partial changes commit | `rolls back at`                  | rolls back at … (ref removal, ref insertion, stage consumption, protection, last removal, block insertion, block deletion, root, collection removal, collection insertion, firehose, ready stamp) |
| Skip the Worker verification before publication                                | `rejects corrupt bytes`          | rejects corrupt bytes before publication and while downloading                                                                                                                                    |
| Ignore swapRecord                                                              | `rejects stale replacement`      | rejects stale replacement and conditional batch before reading storage                                                                                                                            |
| Ignore swapCommit                                                              | `rejects stale replacement`      | rejects stale replacement and conditional batch before reading storage                                                                                                                            |
| Keep the first replacement at a repeated URI                                   | `moves a live picture`           | moves a live picture within a batch and keeps only the final repeated path                                                                                                                        |
| Demand a fresh stage when moving a live picture                                | `moves a live picture`           | moves a live picture within a batch and keeps only the final repeated path                                                                                                                        |
| Turn a duplicate create into a successful empty reply                          | `survives a lost commit`         | survives a lost commit answer and the same create after restart                                                                                                                                   |
| Erase both rows on the first delete                                            | `keeps the second identical`     | keeps the second identical post readable and withdraws the last even with a draft                                                                                                                 |
| Retain the last row after a picture is edited out                              | `edits the last picture`         | edits the last picture out and never authorizes a previously issued redirect                                                                                                                      |
| Erase the unrelated draft at withdrawal                                        | `keeps the second identical`     | keeps the second identical post readable and withdraws the last even with a draft                                                                                                                 |
| Trust a retained file without a reference on redirect reuse                    | `edits the last picture`         | edits the last picture out and never authorizes a previously issued redirect                                                                                                                      |
| Reuse the first account permission after suspension                            | `suspends during download`       | suspends during download and stays withdrawn after departure and restart                                                                                                                          |
| Treat an inactive account as active after eviction                             | `suspends during download`       | suspends during download and stays withdrawn after departure and restart                                                                                                                          |
| Skip the stored digest comparison                                              | `rejects corrupt bytes`          | rejects corrupt bytes before publication and while downloading                                                                                                                                    |
| Use the initial account permission after a concurrent delete                   | `revokes a redirect`             | revokes a redirect while the last post is deleted during download                                                                                                                                 |
| Skip the second host permission check                                          | `rechecks the directory`         | rechecks the directory on both sides of a download                                                                                                                                                |
| Give both members a shared storage prefix                                      | `isolates the same bytes`        | isolates the same bytes for two members and refuses foreign reads                                                                                                                                 |
| Map expiry to MediaNotFound                                                    | `distinguishes an expired stage` | distinguishes an expired stage from a file never uploaded                                                                                                                                         |
| Skip the live grant lookup while the grant is being retired                    | `rechecks retirement`            | rechecks retirement during verification before the first root                                                                                                                                     |
| Drop the reference check from collection eligibility                           | `keeps a concurrent publish`     | keeps a concurrent publish safe from collection after inventory                                                                                                                                   |
| Set the last-reference grace to zero                                           | `waits 48 hours`                 | waits 48 hours from last removal and rechecks a racing publication                                                                                                                                |
| Skip the scan of remaining fields                                              | `rejects concealed`              | rejects concealed, legacy, unsupported and malformed attachments with validation off                                                                                                              |
| Ignore the stored size                                                         | `rejects concealed`              | rejects concealed, legacy, unsupported and malformed attachments with validation off                                                                                                              |
| Ignore the stored MIME type                                                    | `rejects concealed`              | rejects concealed, legacy, unsupported and malformed attachments with validation off                                                                                                              |
| Read live pictures again during the text edit                                  | `measures six`                   | measures six account calls and four then zero then zero storage reads                                                                                                                             |
| Reuse the preflight stage after expiry                                         | `rechecks stage inside`          | rechecks stage inside the transaction                                                                                                                                                             |
| Ignore the changed incarnation                                                 | `rechecks incarnation inside`    | rechecks incarnation inside the transaction                                                                                                                                                       |
| Ignore the changed generation                                                  | `rechecks generation inside`     | rechecks generation inside the transaction                                                                                                                                                        |
| Ignore the changed head                                                        | `rechecks head inside`           | rechecks head inside the transaction                                                                                                                                                              |
| Omit the final confirmation after deactivation                                 | `rechecks active inside`         | rechecks active inside the transaction                                                                                                                                                            |
| Bind the cursor to the head, or ignore it                                      | `pages distinct`                 | pages distinct visible CIDs and continues after a write between pages                                                                                                                             |
| Allow the previous writer to restore ready                                     | `closes on a same-head`          | closes on a same-head old writer even if it stamps ready                                                                                                                                          |
| Return an empty page on index failure                                          | `does not turn`                  | does not turn an unreadable index into an empty list or permission                                                                                                                                |
| Accept deleting files in the source lookup                                     | `refuses reattachment`           | refuses reattachment to an incarnation claimed by collection                                                                                                                                      |
| Accept pictures in a video field                                               | `rejects concealed`              | rejects concealed, legacy, unsupported and malformed attachments with validation off                                                                                                              |
| Remove the explicit image scope check                                          | `bounds reads`                   | bounds reads to a separate proven origin and rejects the wrong grant                                                                                                                              |
| Remove the configured redirect origin                                          | `keeps the second identical`     | keeps the second identical post readable and withdraws the last even with a draft                                                                                                                 |
| Replace a failed verification with invented bytes                              | `rejects corrupt bytes`          | rejects corrupt bytes before publication and while downloading                                                                                                                                    |
| Drop the CIDs from the encoded event                                           | `records exactly the visible`    | records exactly the visible picture CIDs in the committed firehose row                                                                                                                            |
| Commit an identical put again                                                  | `keeps the same head`            | keeps the same head on an unconditional put retry and absent delete                                                                                                                               |

### Offline checks for publication and withdrawal

Run from the worktree root, one check at a time. The common environment was `CI=true npm_config_offline=true pnpm_config_workspace_concurrency=1 VITEST_MAX_WORKERS=1 WRANGLER_SEND_METRICS=false`. The first successful focused test logged a denied write under the default Wrangler log directory. Subsequent tests used `WRANGLER_LOG_PATH=/private/tmp/den4-local-logs`. The first package check exited 3 at `npm pack`. It passed with `npm_config_cache=/private/tmp/den4-npm-cache`, also used for subsequent checks.

| Command                                                                                                        | Exit | Evidence                                               |
| -------------------------------------------------------------------------------------------------------------- | ---: | ------------------------------------------------------ |
| `pnpm config get workspace-concurrency`                                                                        |    0 | 1                                                      |
| `pnpm build`                                                                                                   |    0 | Eight workspace packages                               |
| `pnpm check`                                                                                                   |    0 | Package checks passed on retry                         |
| `pnpm --dir packages/oauth-provider exec vitest run --maxWorkers=1`                                            |    0 | 177 tests                                              |
| `pnpm --dir packages/pds exec vitest run --maxWorkers=1`                                                       |    0 | 647 tests across 44 files on final run                 |
| `pnpm --dir packages/pds exec vitest run --config vitest.config.cli.ts --maxWorkers=1`                         |    0 | 172 CLI tests                                          |
| `pnpm --dir packages/pds exec vitest run test/member-media.test.ts test/member-publish.test.ts --maxWorkers=1` |    0 | 43 upload and 45 publication tests                     |
| `pnpm knip`                                                                                                    |    0 | Existing Vite ignore hint and Node deprecation warning |
| `pnpm --dir packages/pds exec tsc --noEmit --pretty false`                                                     |    2 | Same eight diagnostics as base                         |
| `pnpm --dir packages/pds exec tsc --noEmit -p test --pretty false`                                             |    2 | Same 44 diagnostics as base                            |
| `diff -u /private/tmp/den4-base-src.txt /private/tmp/den4-src.txt`                                             |    0 | Complete source diagnostics identical                  |
| `diff -u /private/tmp/den4-base-test.txt /private/tmp/den4-test.txt`                                           |    0 | Complete test diagnostics identical                    |
| `shasum -a 256 packages/pds/dist/index.js`                                                                     |    0 | Digest above                                           |
| `pnpm exec prettier --check` on all 23 paths listed above                                                      |    0 | TypeScript, changesets and both documents              |
| `git diff --check`                                                                                             |    0 | No whitespace errors                                   |

The first full PDS run exited 1 with 646 passes and a timeout during grant eviction. `pnpm --dir packages/pds exec vitest run test/member-grants.test.ts --maxWorkers=1` passed all 23 alone, exit 0. The pair reproduced with `pnpm --dir packages/pds exec vitest run test/member-publish.test.ts test/member-grants.test.ts --maxWorkers=1 -t 'leaves the member without|retires a rotated successor'` at exit 1. The original compatibility fixture shared the grant test's account. Using an independent directory entry made the same pair pass at exit 0 without changing the grant test or its timeout.

The full and focused runs logged 114 and 63 workerd exception messages respectively, including deliberately refused writes and SQL interruptions. Each logged one RPC disposal warning, also observed on PR 25. Vitest reported no unhandled errors. The tests use generated accounts, local workerd and local storage. No browser, end-to-end suite, hosted deployment, real bucket, external client or multi-host recovery exercise was run. The PR 25 merge and run results above came from the supplied merge record.

## Live managed picture limits and usage · 2026-12-30 UTC

[PR 27](https://github.com/coywolf-llc/den/pull/27) merged live managed picture limits and usage at `b6a89fe92466dc6d2147291a6cf3fea4b049c900` on 2026-12-30 03:47:33 UTC. GitHub Actions [test](https://github.com/coywolf-llc/den/actions/runs/52673442239/job/163009980900) and [e2e](https://github.com/coywolf-llc/den/actions/runs/52673442283/job/163009980847) both passed on tested head `5ae5656c2fc10bcc990854bf4170ab31e3f64a63`.

The base is PR 26 at `cf0072383cfa15342a3be54fed215a5657f41f3b`, 82 commits ahead of the Cirrus PDS 0.20.2 base `758b7bd8b8df0791cbfca164e264b5eed9822e53`. The PR 26 merge and GitHub Actions results above come from the supplied merge record.

### Host contract

The [owner instructions](../../.changeset/den-member-media-limits.md) and [upload setup](../../.changeset/den-member-media.md) cover the new limits. This supersedes the PR 25 requirement to match every limit at startup.

- The host selects the member from its trusted directory on each request. The [Worker](../../packages/pds/src/account-routing.ts) copies the settings before its first await. The proof still binds the member, client, policy, placement, origin, per-file bytes, pixels, stages and collection batch size. Keep the account namespace and its media RPC private.
- Both `maxBytes` and `maxObjects` are required. Each accepts the exact string `"unlimited"` or a positive safe integer through 2^40 bytes or 1,000,000 files respectively. The [configuration validator](../../packages/pds/src/member-media-storage.ts) checks both independently on each side. The [upload handler](../../packages/pds/src/member-media.ts) supplies only these two settings from the confirmed member with each reservation. No HTTP field supplies them.
- Each reservation uses its own request's snapshot, even when an administrator changes a setting while the body is arriving. Two overlapping requests can therefore have different allowances. The [account transaction](../../packages/pds/src/member-media-store.ts) validates the supplied settings, checks the current charge and adds the new file, bytes and stage atomically. An accepted reservation remains valid after a change. The count and byte total must fit in safe integers even when unlimited.
- Lowering either allowance stops new charges that would exceed it. A charged CID still follows the usual grant, stage and integrity checks on retry. Publication, editing, reads, retention and collection never consult the remaining allowance. A reservation stays charged until confirmed deletion.
- The [package entry](../../packages/pds/src/index.ts) exports `readMemberMediaUsage(member)` for the authorized host. One SQL statement returns `usedBytes`, `usedObjects`, `activeStages` (unexpired intents) and `pendingDeletes` (files claimed for deletion awaiting confirmation, including failed deletes). Totals include in-flight writes and unconfirmed deletes. Two drafts can share one file. A failed confirmation, missing ledger row, SQL error or invalid total rejects the read. There is no public route or bucket read.

### Planted faults for live limits

Each row gives a test title or unique title fragment in [member-media.test.ts](../../packages/pds/test/member-media.test.ts) or [member-publish.test.ts](../../packages/pds/test/member-publish.test.ts). The tests use synthetic directory rows in `test/fixtures/pds-worker/members.ts` and the signed request helper in `test/member-approval.ts`, both under `packages/pds/`.

| Fault                                                                  | Test                                    | Assertion                                                                           |
| ---------------------------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------- |
| Put the object count back in the proof                                 | raises the file count                   | The second file returns 200 after the raise.                                        |
| Put the byte allowance back in the proof                               | lowers the byte allowance               | A new file returns 429 after the cut.                                               |
| Hide a public picture after a cut                                      | keeps pictures readable                 | The published CID still redirects with 307.                                         |
| Reapply the lower byte allowance to a charged CID                      | lowers the byte allowance               | The same upload returns 200 and there is only one PUT.                              |
| Default missing bytes to unlimited                                     | requires every limit                    | Omitting `maxBytes` returns 503.                                                    |
| Allow unlimited file size                                              | requires every limit                    | Snapshot validation throws for `maxFileBytes`.                                      |
| Skip both charges under unlimited                                      | counts unlimited usage                  | Two drafts report 67 bytes, one file and two active stages.                         |
| Ignore the winner's bytes in a concurrent upload                       | charges overlapping uploads             | The winner returns 200 and the slower upload returns 429.                           |
| Use the URL's byte allowance or the header's file allowance separately | rejects client quota overrides          | A signed upload with overrides returns 429 and `MediaQuota`.                        |
| Drop client ID, policy or placement separately                         | binds client, policy, placement         | The proof input equals the complete fixed configuration including all three fields. |
| Return zeros after a SQL failure                                       | rejects a failed usage read             | The read rejects while the stage table is unavailable.                              |
| Use the account's startup allowance                                    | raises the file count                   | After the raise, the second upload returns 200.                                     |
| Skip validation in the account                                         | revalidates both allowances             | The private reservation rejects malformed limits and leaves usage unchanged.        |
| Let bytes or count overflow separately                                 | keeps unlimited usedBytes / usedObjects | Reaching the largest safe integer succeeds, then another file returns 429.          |
| Share a mutable settings object with the host                          | through a concurrent change             | The earlier request returns 200, the later one 429 and the reservation settles.     |
| Return the RPC row directly                                            | counts unlimited usage                  | The host result has no `Symbol.dispose`.                                            |

### Offline checks for live limits

Node 26.15.1 and pnpm 11.24.0 produced PDS entry SHA-256 `c21b7fe403287edca59e8a3b93987f97fc698d933c102034e69fa16571bc10ee`. The built declaration for `readMemberMediaUsage` contains exactly four numeric fields. The original RPC result also carried a disposal method. The Worker disposes it and returns plain data.

The first focused run on PR 26 exited 1 with 11 failures and 87 passes. A raise, a cut and a public read after a cut each returned 503. All 20 distinct faults above were applied separately. Each named assertion failed with exit 1 under the focused Vitest command restricted to the relevant file and title. The file hash matched its original value after each restoration.

Ran checks serially with `CI=true npm_config_offline=true pnpm_config_offline=true pnpm_config_workspace_concurrency=1 VITEST_MAX_WORKERS=1 WRANGLER_SEND_METRICS=false` and temporary npm and Wrangler directories. The first workspace test stopped at a sandbox denial of the conformance suite's deliberate cross-origin fetch to `elsewhere.test`. There was no process exit code. The successful repeat used a temporary Node preload to reject non-loopback HTTP fetches before DNS, including that request and four from the local reference suite. The CLI fixture passed all 12 tests separately under the same restriction. No test files were excluded from the workspace command.

| Command                                                                                                        | Exit | Result                                              |
| -------------------------------------------------------------------------------------------------------------- | ---: | --------------------------------------------------- |
| `pnpm build`                                                                                                   |    0 | Workspace build                                     |
| `pnpm check`                                                                                                   |    0 | Package validation                                  |
| `pnpm test` with offline preload                                                                               |    0 | 1,259 tests including 659 PDS and 172 PDS CLI tests |
| `pnpm --dir packages/pds exec vitest run test/member-media.test.ts test/member-publish.test.ts --maxWorkers=1` |    0 | 54 upload and 46 publication tests                  |
| `pnpm knip`                                                                                                    |    0 | Vite ignore hint and Node deprecation warning       |
| `pnpm --dir packages/pds exec tsc --noEmit --pretty false`                                                     |    2 | Same eight diagnostics as PR 26                     |
| `pnpm --dir packages/pds exec tsc --noEmit -p test --pretty false`                                             |    2 | Same 44 diagnostics as PR 26                        |
| `diff -u` on both pairs of compiler logs                                                                       |    0 | Complete diagnostics identical                      |
| `pnpm exec prettier --check` on all 13 changed paths                                                           |    0 | Source, tests, changesets and documents             |
| `git diff --check`                                                                                             |    0 | No whitespace errors                                |

The workspace and focused logs contain 142 and 70 workerd exception messages respectively, including deliberately rejected RPC calls and failed SQL reads. Each also contains the RPC disposal warning seen on PR 26. Vitest reported no unhandled errors. No browser, end-to-end suite, external client, live bucket, hosted checks, deployment or release was exercised.

## Verified private import and recovery · 2026-12-30 UTC

Step 4c is local and uncommitted on `codex/member-media-import`. The supplied PR 27 merge record above agrees with the local merge and second parent. The base is 84 commits ahead of Cirrus PDS 0.20.2 at `758b7bd8b8df0791cbfca164e264b5eed9822e53`. No consumer pin, release or hosted operation changed.

### Recovery contract

Follow the [host instructions](../../.changeset/den-member-recovery.md). The directories, credentials, bucket and private RPC belong to the host. For a restore or move, take a complete backup while the source is active, freeze both writers and close dispatch, including file delivery and firehose access. Inactive repositories can still be read privately. A replacement requires a verified seal. An unchanged, ready member can pause and resume on the same object without a restore. An already active, ready member can retry activation.

- **Replacement.** The generic import path refuses all managed archives. The private path checks the confirmed destination ID, DID, key generation and public signing key. The existing startup check verifies the signing pair. Den reads a single-root CAR with CID verification, verifies the signature, DID and complete reachable MST and leaves using the installed repository library, checks the pinned head and revision, and retains only reachable blocks. An open destination is refused even with no root. No existing open repository is scanned or repaired.
- **Atomicity.** The account queue serializes import, reset, publication, retirement and activation. Replacement checks the inactive generation again after verification. One SQLite transaction replaces blocks, collections, root, revision, invisible references and recovery progress. A managed reset clears those indexes and import tracking together. Neither clears the charged file ledger or leases. Never infer recovery from `blob_index`, `imported_blobs`, an ordinary upload, or a pre-existing file.
- **Inventory.** One entry per distinct (CID, full record URI) includes the record CID, declared size and MIME type. Requests return at most 16 entries, with an exclusive pair as the position. A full page always continues. An empty final page needs the independently confirmed end. The host supplies its own ordered manifest entries, including every record sharing a CID. Den rejects a skipped, repeated or mismatched page. On interruption read `matched`, `verifiedThrough` and `sealed` from the private inventory. Persist the ticket on the host. A missing ticket or invalidated session requires a new private import.
- **Status.** Managed `checkAccountStatus` reports activation only for an active repository. It counts distinct checked files from the matching import or visible references after activation. A failed status read returns 503. The generic missing-blob endpoint refuses managed requests. Only the private inventory and seal authorize recovery.
- **Files.** The Worker checks the original CID, format, pixels and declared size before reserving. Recovery can exceed the current space and object allowances. One charge per CID survives retries and interrupted writes. The Worker reads each destination file back through the existing bounded adapter. A retry of a verified CID only reads it. Each manifest page rereads the referenced files before advancing. A failed recheck removes positive evidence and resets manifest progress. Correct the cause and retry from verified backup bytes. A failed read never authorizes a deletion. Use the same private, exclusively controlled bucket through verification and activation. SQL cannot prevent an external bucket modification. The file origin still checks the bytes before every delivery.
- **Unsupported records.** Keep the source archive and original bytes. The inventory identifies legacy blobs without a declared size, unsupported formats and locations, videos, conflicting declarations, excessive sizes and rejected picture bytes. An invalid attachment closes the record, including its other candidates. The administrator can reconcile a bad backup, wait for explicit support for a format or field, or arrange an authorized source edit and repeat the backup at a new signed head. Changing a picture to strip metadata, resize it or transcode it changes the CID. Never substitute that derivative under the original CID.
- **Seal and switch.** Only the final matching page can seal. The account rechecks every reference and verified file incarnation before sealing and again inside the activation transaction. The latter consumes the seal, makes the references visible and marks the new generation ready. Generation changes, block or reference mutations, changed incarnations, old writes and same-head imports discard stale verification. Permanent retirement fences the inactive source at its expected head and revision, advances its generation and prevents reopening after eviction. It is a separate host-coordinated operation across objects. Never retire the destination of an in-place restore.
- **Retention.** Drain in-flight writes and claimed deletes before taking the source offline. If a target is stuck with a pending deletion, keep it private and restore to a fresh object. Until sealing, prior files and stages stay charged and collection is closed. Sealing clears due dates on referenced files. For the rest it preserves longer deadlines and starts at least 48 hours of grace after the later of sealing or stage expiry. Existing protected or held files remain protected. Normal collection still requires an active ready account.

### Durable state and removal

| State                                                                                                                | Lifetime                                                                                                                                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `member_recovery` singleton, including import ID, head, revision, generation, total, matched position and completion | Created by the replacement transaction. Deleted on activation, replacement, reset, retirement, generation change or a change to the indexed snapshot or checked file. Deletion closes the seal. An interrupted private restore retains its one row across eviction.                              |
| `member_pause` singleton with head, revision and the shared generation                                               | Created only when a current ready account deactivates. Resume consumes it. A write to the head, revision, either generation, indexed head, phase, retirement flag, blocks, references or files removes it and closes the inactive index. Import and reset perform such writes. No timed cleanup. |
| `record_blob.issue`                                                                                                  | Private diagnostic on the affected reference. Replacement and reset delete the references. Unsupported rows cannot be activated. Ordinary record replacement or deletion removes that URI's rows.                                                                                                |
| `record_blob.verified`                                                                                               | Holds the checked incarnation for this import only. Failed rechecks clear the CID's evidence. Activation clears this column. Invalidated imports have no matching receipt. Reimport, reset and ordinary reference removal delete the rows.                                                       |
| `member_media.retired`                                                                                               | The single placement row persists for the life of the account object. Retirement is permanent. Only destruction of the object removes the fence.                                                                                                                                                 |
| Existing `member_file` and `member_stage`                                                                            | Ordinary successful collection releases a file charge after confirmed deletion. Publication consumes a selected stage and collection prunes expired leases. Recovery creates no stages.                                                                                                          |

### Dwelling recovery changes still required

All paths below are relative to `trials/p1/`. No Dwelling files changed.

| File                             | Required change                                                                                                                                                                                                                                                                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `den-media-archive.mjs`          | Keep the independent signed snapshot and reachable-block checks. Extend the post-only CID map to ordered per-record manifest entries with URI, record CID, type and size. Retain the original files, pin the member and signing generation, and detect conflicting declarations.                                                      |
| `den-media-recovery.mjs`         | Back up via scoped reads before replacing an object. Replace raw bucket writes, key comparisons, `trackBlob`, generic import and `listMissingBlobs` with the private import, inventory, restore and verification functions. Persist the ticket across reloads. Check the seal, old writer fence and restored records before dispatch. |
| `staging/den-reader-images.mjs`  | Back up with `readMemberPicture`. Replace the second obsolete missing-blob loop, manual tracking and index rebuild with paged recovery and seal verification. Keep the wrong-member and withdrawal assertions.                                                                                                                        |
| `staging/den-poll-fixture.mjs`   | Remove obsolete inventory and tracking methods from the managed recovery allowlist. Expose scoped host functions in the private fixture, resolve the member independently and keep ordinary polling separate.                                                                                                                         |
| `staging/den-reader-restore.mjs` | Use the confirmed inactive destination and private signed import. Carry the ticket through journal and session restoration. Restore pictures and current suppressions, verify the manifest and require a seal to activate the replacement. Remove the post-activation rebuild.                                                        |
| `five-recovery.mjs`              | Replace observation of hint indexes with per-member manifests and authorized reads. Exercise interruptions, stale generations and missing files with five independent tickets. Require all intended source fences and seals before switching.                                                                                         |
| `staging/den-restore-fence.mjs`  | Keep the original writer shutdown and session checks. Drain the old writer, verify its final head and call `retireMemberWriter` for each replaced account. Preserve the stopped source on any uncertain outcome.                                                                                                                      |

Keep the historic media index experiments separate. The integrated host still needs its managed pin, artifact digests, routing, storage configuration, grants, quotas, isolated file origin, suppression policy and real recovery drill reviewed together.

### Fault verification for recovery

The 50 rows below each represent a separate temporary production change and focused local Vitest run. The final run for **each row exited 1 with an AssertionError** in the named test. The runner restored and compared every affected file after each run. Rows 13 and 14 exercise both entry points with the same guards removed. Rows 20 and 45 use the same omitted retirement to test activation and actual publication independently. The first test is in [member-media.test.ts](../../packages/pds/test/member-media.test.ts). The rest are in [member-recovery.test.ts](../../packages/pds/test/member-recovery.test.ts). Run from `packages/pds` with `node_modules/.bin/vitest run test/member-recovery.test.ts --maxWorkers=1 -t '<title>'` and the offline settings below. An interrupted backfill is inapplicable because there is no backfill path. Rows 1, 25, 28 and 29 cover refusal and interrupted private replacement and verification.

| Run | Fault in production code                                                | Failing test                                                                         |
| --: | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
|   1 | Open an existing repository when the option is enabled                  | never opens an existing repository by enabling the option                            |
|   2 | Omit legacy attachments                                                 | retains legacy references in a bounded diagnostic page                               |
|   3 | Drop all unsupported attachments                                        | names every unsupported format, video, oversized image and unknown field by record   |
|   4 | Certify an upload without a destination GET                             | repairs corrupt destination bytes and rechecks before sealing                        |
|   5 | Accept a different valid JPEG of the same length under the expected CID | refuses wrong bytes under the expected name before writing                           |
|   6 | Skip the input size comparison                                          | reports the right bytes with a wrong declared size                                   |
|   7 | Reserve and upload an unexpected CID                                    | refuses an unexpected CID without reserving it                                       |
|   8 | Charge again on retry                                                   | retries a lost PUT and an interrupted read without charging twice                    |
|   9 | Apply today's byte allowance during recovery                            | restores and counts above lowered byte and object limits                             |
|  10 | Accept an unconfirmed empty continuation                                | requires confirmed empty continuation and rejects a repeated page after restart      |
|  11 | Replay a previously matched manifest page                               | requires confirmed empty continuation and rejects a repeated page after restart      |
|  12 | Ignore the manifest record CID                                          | requires an exact independent manifest and explicit end even for an empty repository |
|  13 | Remove the activation guards for a direct call                          | refuses premature direct activation                                                  |
|  14 | Remove the activation guards for HTTP                                   | refuses premature HTTP activation                                                    |
|  15 | Allow inventory and collection claims before sealing                    | keeps the old life charged until seal and applies the full collection grace          |
|  16 | Remove the new grace interval                                           | keeps the old life charged until seal and applies the full collection grace          |
|  17 | Reuse the receipt on a same-head import                                 | invalidates a seal on a same-head reimport and ignores an existing file              |
|  18 | Ignore an older writer stamping the same head                           | invalidates a seal on an older same-head write through downgrade and upgrade         |
|  19 | Ignore a changed record block                                           | discards verification on a record change during recovery                             |
|  20 | Skip permanent source retirement before a delayed activation            | retires the old writer permanently across a switch and eviction                      |
|  21 | Return an empty inventory after a failed SQL read                       | never interprets a failed inventory read as empty                                    |
|  22 | Ignore the owner and import ticket when reading another member's page   | rejects another member and a different import receipt on every private page          |
|  23 | Seal without a file despite only historical upload tracking             | cannot seal a missing picture using old markers or upload tracking                   |
|  24 | Skip the file check at activation                                       | rejects a missing incarnation at activation even after a seal                        |
|  25 | Discard the private import on restart                                   | resumes after import, verified upload, seal and activation                           |
|  26 | Forget verified uploads on restart                                      | resumes after import, verified upload, seal and activation                           |
|  27 | Drop the seal on restart                                                | resumes after import, verified upload, seal and activation                           |
|  28 | Restart midway without the saved position                               | advances across a partially verified multi-page manifest and resumes                 |
|  29 | Interrupt replacement outside its enclosing transaction                 | rolls back an interruption after replacing the blocks and references                 |
|  30 | Interrupt sealing without rollback                                      | rolls back reset, seal and activation interruptions                                  |
|  31 | Interrupt activation without rollback                                   | rolls back reset, seal and activation interruptions                                  |
|  32 | Interrupt reset without rollback                                        | rolls back reset, seal and activation interruptions                                  |
|  33 | Skip commit signature verification                                      | checks owner, key, signed head, revision and incoming leaves before replacing        |
|  34 | Permit an active empty destination                                      | refuses an open destination and the generic import even with no pictures             |
|  35 | Ignore the expected signed head                                         | checks owner, key, signed head, revision and incoming leaves before replacing        |
|  36 | Ignore the expected revision                                            | checks owner, key, signed head, revision and incoming leaves before replacing        |
|  37 | Accept an old upload completion after reimport                          | drops a stale PUT completion after another import                                    |
|  38 | Ignore a changed reference during verification                          | restarts verification after a change of reference during the final read              |
|  39 | Ignore an incarnation change during verification                        | restarts verification after a change of incarnation during the final read            |
|  40 | Keep old progress after the generation changes                          | restarts verification after a change of generation during the final read             |
|  41 | Skip the destination reread during manifest verification                | repairs corrupt destination bytes and rechecks before sealing                        |
|  42 | Suppress the report for rejected metadata                               | reports metadata and declared type problems without altering a CID                   |
|  43 | Allow an older root write after retirement                              | retires the old writer permanently across a switch and eviction                      |
|  44 | Skip the declared type comparison on input                              | reports metadata and declared type problems without altering a CID                   |
|  45 | Keep a former writer able to publish with its retained grant            | prevents publication by the old object with a retained grant after the switch        |
|  46 | Expose the private inventory on the generic migration route             | keeps managed inventory private on the generic migration route                       |
|  47 | Report an inactive import as activated because it has records           | reports only checked files in managed migration status                               |
|  48 | Use historical tracking to report restored pictures                     | reports only checked files in managed migration status                               |
|  49 | Return successful empty status on a managed read error                  | reports a failed managed status read as unavailable                                  |
|  50 | Ignore a head replacement during the final file read                    | restarts verification after a change of head during the final read                   |

The initial managed status tests failed before the fix. Historical tracking counted a missing picture and the presence of records implied activation. A failed SQL read returned HTTP 200 with zero totals. The first quota mutation exited 1 on an uncaught quota rejection. Requiring a resolved upload result made the failure an assertion. The input digest case was repeated with two valid same-length JPEGs. The unexpected-CID case was repeated with the matching size to demonstrate the actual unwanted upload. Both activation tests require refusal even when the caller holds valid account credentials.

### Local files

| Area                                                                          | Paths                                                                                                         |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Public exports, private host functions, scoped file repair and read deadlines | `packages/pds/src/index.ts`, `member-recovery.ts`, `member-media-storage.ts`, `member-media.ts`               |
| Account confirmation, schema, diagnostics, receipts and activation            | `packages/pds/src/account-do.ts`, `member-media-store.ts`, `member-recovery-store.ts`, `member-references.ts` |
| Pause and resume safeguards and tests                                         | `packages/pds/src/member-activity.ts`, `packages/pds/test/member-publish.test.ts`                             |
| Archive, serialization and transaction boundaries                             | `packages/pds/src/repo/member-import.ts`, `repo/engine.ts`, `repo/facet.ts`, `repo/storage.ts`                |
| Ordinary import and activation routes                                         | `packages/pds/src/validation.ts`, `xrpc/repo.ts`, `xrpc/server.ts`                                            |
| Synthetic account fixtures and recovery drill                                 | `packages/pds/test/fixtures/pds-worker/members.ts`, `packages/pds/test/member-recovery.test.ts`               |
| Upgrade steps and history                                                     | `.changeset/den-member-recovery.md`, `FORK.md`, `plans/in-progress/den-maintenance.md`                        |

### Offline verification before the pause correction

Run commands serially with Node 26.15.1, pnpm 11.24.0, `CI=true npm_config_offline=true pnpm_config_offline=true pnpm_config_workspace_concurrency=1 VITEST_MAX_WORKERS=1 WRANGLER_SEND_METRICS=false`, temporary npm and Wrangler directories and a temporary Node preload rejecting non-loopback HTTP fetches before DNS. Tests use local workerd, synthetic member identities and fixture buckets. The PDS entry SHA-256 is `25d0f77441325768897202777f17521f5c9bae13fa4cad9e2df39e370a3c90b3`. The OAuth provider entry SHA-256 is `a2192575f69e71a34968db7e63bfadc21eb379d7b664ac3726e0714602b4bfc6`.

The [recovery test](../../packages/pds/test/member-recovery.test.ts) publishes four posts using an approved client, exports the signed CAR, saves the original pictures and per-record manifest, retires the source, restores and seals a second object, activates over HTTP and compares the head, revision, records and served bytes. It also exercises ordinary imports and reactivation in a fresh standalone object and a member without `MEDIA`. The existing publication and transfer suites retain their standalone and empty native index cases.

The initial synthetic import exposed a difference between a JSON link and a decoded CBOR CID. The private importer now requires a tagged CID in that position. The early focused runs also exposed unhandled rejection reporting on RPC thenables and an eviction timeout with a live stub. The tests now await normal promises for rejected RPC and dispose the old facet before eviction. The first workspace run passed 1,297 tests. The final run includes two further managed status tests.

| Command                                                                                                                                                                  | Exit | Final result                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---: | ------------------------------------------------------------- |
| `pnpm build`                                                                                                                                                             |    0 | Workspace packages built                                      |
| `pnpm check`                                                                                                                                                             |    0 | Package validation passed                                     |
| `pnpm test`                                                                                                                                                              |    0 | 1,299 passed, including 699 PDS and 172 PDS CLI tests         |
| `pnpm --dir packages/pds exec vitest run test/member-recovery.test.ts test/member-media.test.ts test/member-publish.test.ts test/transfer-review.test.ts --maxWorkers=1` |    0 | 147 passed, including 40 recovery tests                       |
| `pnpm knip`                                                                                                                                                              |    0 | Existing Vite configuration hint and Node deprecation warning |
| `pnpm --dir packages/pds exec tsc --noEmit --pretty false`                                                                                                               |    2 | Same eight diagnostics as the clean base                      |
| `pnpm --dir packages/pds exec tsc --noEmit -p test --pretty false`                                                                                                       |    2 | Same 44 diagnostics as the clean base                         |
| `diff -u` for each complete compiler log against its own pre-edit run                                                                                                    |    0 | Both pairs identical                                          |
| `pnpm exec prettier --check` on all 20 changed paths                                                                                                                     |    0 | Source, tests, changeset and documents                        |
| `git diff --check`                                                                                                                                                       |    0 | No whitespace errors                                          |

Local workerd logged 193 exception messages during the final workspace tests and 126 during the focused tests, including deliberately refused calls and interrupted SQL. Both runs repeated the existing RPC disposal warning. Vitest reported no unhandled errors. No browser, end-to-end suite, real installation, live storage, hosted check, deployment, release, external transfer or production-size capacity test was run. The PR 27 run results come from the supplied merge record.

## Managed picture pause and resume · 2026-12-30 UTC

A member can deactivate and reactivate the same unchanged, ready account through the server routes or directly through the repository facet. The previous step 4c build closed the index on every deactivation. The initial regression run reproduced this with four failed assertions, including HTTP 409 on resume. The corrected build retains the existing phases. Repository activity controls access independently of the phase.

### Proof and lifetime

- On the transition from active to inactive, SQLite advances both generations together. It saves the root, revision and common generation only for a current `ready` index on an unretired writer. A repeated deactivation leaves the proof alone. The singleton survives object eviction. Startup replaces the previous activity guards once and never infers a pause from an inactive row.
- While inactive the member cannot list pictures, obtain redirects or file bytes, upload, write records or publish. A status read on an empty managed object cannot create the first commit. An inactive object can still support private recovery reads. Keep the bucket exclusive to Den. The proof covers the file ledger and incarnations. Delivery continues to check the actual bytes.
- No new collection claims or stage pruning run during a pause. A stage can expire without changing a reference or file. An upload reserved before the pause can finish its PUT but stays private and charged. An earlier delete can finish only for an unreferenced, unstaged file already claimed by the active collector. Its ledger row and charge stay until a retry after resume confirms deletion. Every claim excludes any CID named by a record, including invisible references.
- Direct activation and SQL updates both check the saved pause or a complete seal in the activation transaction. Resume consumes the proof and advances both generations again. It leaves the references and files in place and performs no bucket reads. An imported member instead consumes the checked seal and publishes the verified references. Updating activity and the root or revision in one statement, or replacing the activity row, cannot bypass the checks.
- A write to the root or revision, including an identical value, or to the protected metadata listed in [durable state](#durable-state-and-removal) invalidates the pause. Inserts, updates and deletes on blocks, references and files invalidate it even if another statement later restores the old values. An import of the same head and a reset also discard the proof. A closed account stays closed. A replacement needs the verified import and seal. A retired writer cannot reopen.
- The correction touches `packages/pds/src/member-activity.ts`, `member-media-store.ts`, `member-recovery-store.ts`, `repo/engine.ts`, `repo/storage.ts`, the member fixtures, publication and recovery tests, the changeset, this plan and `FORK.md`. The [Dwelling changes](#dwelling-recovery-changes-still-required) concern replacement and recovery only. No new host calls are needed for a normal pause.

### Fault verification for pause and resume

Each row changed production code for one focused test, then restored and compared the affected files byte for byte. All 34 final runs exited 1 with an `AssertionError` in the named test. Rows 1–28 are in [member-publish.test.ts](../../packages/pds/test/member-publish.test.ts). Rows 29–34 are in [member-recovery.test.ts](../../packages/pds/test/member-recovery.test.ts) and include repeat checks of the existing recovery protections after the SQL changes. Run the selected test from `packages/pds` with `node_modules/.bin/vitest run test/<file> --maxWorkers=1 -t '<title>'` and the offline settings above.

|   # | Temporary fault                                        | Failing test                                                                           | Observed failure                        |
| --: | ------------------------------------------------------ | -------------------------------------------------------------------------------------- | --------------------------------------- |
|   1 | Drop the ready proof                                   | resumes four pictures twice across pauses and eviction without bucket reads            | Resume returned `MediaSealRequired`     |
|   2 | Freeze both generation counters                        | resumes four pictures twice across pauses and eviction without bucket reads            | Generation stayed at 1 instead of 3     |
|   3 | Require a seal after every deactivation                | pauses and resumes through the normal HTTP routes                                      | HTTP returned 409 instead of 200        |
|   4 | Allow a paused read                                    | keeps pictures, listings, writes, publication, uploads and collection off while paused | Received a 307 instead of a 404         |
|   5 | Allow paused upload reservations                       | keeps pictures, listings, writes, publication, uploads and collection off while paused | One unexpected PUT                      |
|   6 | Allow inactive inventory and claims                    | keeps pictures, listings, writes, publication, uploads and collection off while paused | One unexpected delete                   |
|   7 | Trust a same-head write and a later ready stamp        | refuses resume after a paused older same-head write                                    | Resume succeeded                        |
|   8 | Ignore block updates                                   | refuses resume after a paused block change                                             | Resume succeeded                        |
|   9 | Ignore reference updates                               | refuses resume after a paused reference change                                         | Resume succeeded                        |
|  10 | Ignore changes to file incarnations                    | refuses resume after a paused file change                                              | Resume succeeded                        |
|  11 | Ignore reference deletion                              | refuses resume after a paused reference deletion                                       | Resume succeeded                        |
|  12 | Ignore file deletion                                   | refuses resume after a paused file deletion                                            | Resume succeeded                        |
|  13 | Trust a different pair of aligned generations          | refuses resume after a paused paired generation change                                 | Resume succeeded                        |
|  14 | Ignore changes to the revision                         | refuses resume after a paused revision change                                          | Resume succeeded                        |
|  15 | Ignore the indexed generation                          | refuses resume after a paused index generation change                                  | Resume succeeded                        |
|  16 | Reuse the pause on a same-head import                  | requires a seal after importing the same head during a pause                           | Resume succeeded                        |
|  17 | Skip permanent retirement                              | refuses a retired writer that was paused while ready                                   | Resume succeeded                        |
|  18 | Promote a closed index during deactivation             | keeps an already closed account closed through a pause                                 | Resume succeeded                        |
|  19 | Check draft expiry as part of the proof                | ignores draft expiry during a pause and keeps the live picture                         | Resume returned `MediaSealRequired`     |
|  20 | Accept a simultaneous head write and activation        | enforces pause checks on older SQL activation and simultaneous head writes             | SQL update succeeded                    |
|  21 | Drop the SQL guard after invalidation                  | enforces pause checks on older SQL activation and simultaneous head writes             | SQL update succeeded                    |
|  22 | Allow replacement of the activity row                  | enforces pause checks on older SQL activation and simultaneous head writes             | SQL replacement succeeded               |
|  23 | Keep the proof and repository on reset                 | requires a seal after reset during a pause                                             | Resume succeeded                        |
|  24 | Infer a pause for a new inactive member                | does not infer a pause for a new inactive destination                                  | Activation succeeded                    |
|  25 | Settle an earlier PUT while inactive                   | keeps a late upload private across a pause                                             | The private `writing` claim disappeared |
|  26 | Settle an earlier delete while inactive                | retries a claimed deletion after the pause without touching a live file                | Counted a deletion during the pause     |
|  27 | Allow the first commit while paused                    | prevents a lazy first commit during an empty pause                                     | A status read created a root            |
|  28 | Leave the old deactivation trigger installed           | replaces the old deactivation trigger before a ready pause                             | Resume returned `MediaSealRequired`     |
|  29 | Skip the SQL verification check                        | rejects a missing incarnation at activation even after a seal                          | SQL activated a missing incarnation     |
|  30 | Keep verified references invisible                     | publishes only a complete seal on older SQL activation                                 | The restored bytes were unavailable     |
|  31 | Remove both guards for direct activation               | refuses premature direct activation                                                    | Activation succeeded                    |
|  32 | Remove both guards for HTTP activation                 | refuses premature HTTP activation                                                      | HTTP returned 200 instead of 409        |
|  33 | Skip both file checks at activation                    | rejects a missing incarnation at activation even after a seal                          | Activation succeeded                    |
|  34 | Consume the receipt outside the activation transaction | rolls back reset, seal and activation interruptions                                    | The interrupted snapshot changed        |

### Offline verification after the correction

The four-picture test pauses and resumes twice across object eviction. It compares the head, revision, both generations, references and file rows and checks the public list and all four redirects before the first bucket GET. It then reads and compares all four original pictures. The separate HTTP test uses both authenticated account routes. The focused run includes the four-post recovery drill and the standalone and no-`MEDIA` cases.

During development the late-upload test showed that a private stage already exists at reservation time. The test checks that the file remains charged and in `writing` until retry. Rejecting lazy creation inside the initialization lock also broke the object context. The engine now returns the refusal outside that lock and storage still checks activity at commit. The sealed activation trigger handles publication separately to avoid scanning references on a normal resume.

The same offline settings and commands as the [initial run](#offline-verification-before-the-pause-correction) apply. The corrected PDS entry SHA-256 is `e4bd86fce7d4e205920fe9e908ee35dc5e1afc7eaf2a9b226a15408f397053e0`. The OAuth provider entry is unchanged.

| Command                                                                                                                                                                  | Exit | Result                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---: | ------------------------------------------------------------- |
| `pnpm build`                                                                                                                                                             |    0 | Workspace packages built                                      |
| `pnpm check`                                                                                                                                                             |    0 | Package validation passed                                     |
| `pnpm test`                                                                                                                                                              |    0 | 1,323 passed, including 723 PDS and 172 PDS CLI tests         |
| `pnpm --dir packages/pds exec vitest run test/member-recovery.test.ts test/member-media.test.ts test/member-publish.test.ts test/transfer-review.test.ts --maxWorkers=1` |    0 | 171 passed                                                    |
| `pnpm knip`                                                                                                                                                              |    0 | Existing Vite configuration hint and Node deprecation warning |
| `pnpm --dir packages/pds exec tsc --noEmit --pretty false`                                                                                                               |    2 | Eight existing source diagnostics                             |
| `pnpm --dir packages/pds exec tsc --noEmit -p test --pretty false`                                                                                                       |    2 | 44 existing test diagnostics                                  |
| `diff -u` on each full compiler log against the clean PR 27 base                                                                                                         |    0 | Identical in both cases                                       |
| `pnpm exec prettier --check` on the 22 changed paths                                                                                                                     |    0 | Source, tests, changeset and documents                        |
| `git diff --check`                                                                                                                                                       |    0 | No whitespace errors                                          |

The workspace run logged 227 workerd exceptions and the focused run logged 158, including deliberately refused RPC and SQL operations. Both reported the existing RPC disposal warning once. Vitest reported no unhandled errors. These are local results with synthetic accounts. No browser, external network, hosted service, end-to-end run, real installation, deployment or release was used. Dwelling scripts and pins are unchanged.

## JPEG pictures with declared restarts · 2026-12-31 UTC

[PR 29](https://github.com/coywolf-llc/den/pull/29) merged support for JPEG pictures with declared restarts at `6dd2ef2c92dbd2ed2631e81e39f6eee5761f1cc9` on 2026-12-31 19:39:58 UTC. GitHub Actions [test](https://github.com/coywolf-llc/den/actions/runs/53026303187/job/164191547229) and [e2e](https://github.com/coywolf-llc/den/actions/runs/53026303196/job/164191547113) both passed on tested head `5b90cdf647fedbf8a0d4686532408f14a20c8230`. The owner supplied the check record. Local Git confirmed the tested head is the second parent and both trees are `496f8095067595ebffd9a6e330ba4d6626c72a1c`.

A browser check of the private Dwelling trial found that Den refused every JPEG from the canvas of WebKit 27.2 with `InvalidPicture`. Such a file declares a restart interval of one row of blocks (`FF DD`) and restarts its scan with `FF D0` to `FF D7`. The structural check accepted neither. Chromium and Firefox write no interval, so their files passed.

`jpeg()` in `packages/pds/src/member-picture.ts` now accepts one interval above zero before the scan. The scan must then hold exactly `ceil(units / interval) - 1` restarts, numbered in order, each part with data. The number of units follows from the size and the largest sampling of the frame. A scan with one component counts single blocks. Without a declared interval the check is unchanged. Restarts add no metadata, so nothing else becomes possible in an accepted file.

| Check                                                                                                            | Exit | Result                                                          |
| ---------------------------------------------------------------------------------------------------------------- | ---: | --------------------------------------------------------------- |
| `pnpm --dir packages/pds exec vitest run test/member-media.test.ts` on the earlier `member-picture.ts`           |    1 | The new test failed on the file from WebKit                     |
| The same command with the correction                                                                             |    0 | 55 passed                                                       |
| 18 files from the canvas of WebKit 27.2, 1 to 4,096 pixels wide, in color and in gray, after removal of metadata |    0 | All accepted                                                    |
| `pnpm build`, `pnpm check`, `pnpm test`, `pnpm knip` with `CI=true` and offline packages                         |    0 | 1,324 passed, including 724 PDS and 172 PDS CLI tests           |
| `pnpm --dir packages/pds exec tsc --noEmit --pretty false`                                                       |    2 | The eight existing source diagnostics, none in the changed file |

The test keeps one of the WebKit files and refuses 14 changed forms of it or of the existing sample. These are local results with invented pictures. No physical iPhone, real R2 bucket or hosted Worker was used. No deployment, package publication or release. The Den revision that Dwelling uses is unchanged.

## Lifetime of unpublished managed pictures · 2027-01-02 UTC

The [host instructions](../../.changeset/den-member-draft-life.md) apply to managed members only. To give an unused upload about a day, set `MEDIA.limits.maxDraftSeconds` to `86_400` in both independently resolved configurations. Dwelling can retire its trial timers when it adopts this version. Hosts never need access to Den's tables.

### Retention decisions

- The [configuration validator](../../packages/pds/src/member-media-storage.ts) accepts whole seconds from 3,600 through the current stage plus grace (259,200). Omit the property for the existing behavior. Invalid values, including `"unlimited"`, fail configuration. The setting belongs in [the proof](../../packages/pds/src/account-routing.ts) because it can authorize deletion of an existing file. Only the two intake allowances can differ between a request and a running account. Restart the object with the matching setting after changes. Existing deadlines are stored, so changing the setting alone does not rewrite them.
- [The ledger](../../packages/pds/src/member-media-store.ts) adds `member_file.everReferenced` in its startup transaction. Old rows have SQL NULL and keep the longer lifetime, including on retry. Only a new upload reservation writes zero. A reference insertion sets one for the matching incarnation inside the signed publication or import transaction. The update rolls back with a failed commit. A [restored file](../../packages/pds/src/member-recovery-store.ts) arrives after its signed reference and starts at one. Removing a record never clears the fact. Once deletion is confirmed a new upload of the same CID has its own incarnation and history.
- On reservation and successful settlement the draft stage gets the full configured time. The file is due at the latest stage expiry. The existing publication checks require a live stage at both verification and commit. At the exclusive deadline publication fails, even if collection has yet to prune the row. After first publication the ordinary rule applies, including to subsequent stages. Withdrawal allows collection 48 hours after the later of the last reference removal and last stage expiry.
- The [account alarm](../../packages/pds/src/account-do.ts) previously cleaned up passkey and OAuth state only. Without the setting that remains its only job. With it, the account uses the [same ten-second collection turn](../../packages/pds/src/member-media.ts) as the host, with its local ledger and configured bucket. One turn prunes up to `collectionLimit` stages and considers up to that many files. Only confirmation of the exact claimed delete releases the charge.
- Reservation schedules a wake even if the PUT never settles. Startup and [reactivation](../../packages/pds/src/repo/facet.ts) check the saved deadlines. After bucket I/O the alarm reads the ledger again. It respects write leases, suspended accounts, protected files and remaining references. A backlog gets another turn after one second. A failed delete waits a minute before retry. With no work it returns to the usual daily cleanup. Expiration blocks publication on time even if a stopped account or a failed delete delays removal.

### Regression evidence

The first focused run on the original implementation exited 1 at the one-hour boundary in [the media test](../../packages/pds/test/member-media.test.ts), after the assertion one millisecond earlier passed. The saved assertion was

```text
AssertionError: expected { deleted: +0, failed: +0 } to deeply equal { deleted: 1, failed: +0 }
```

A second red test caught a pause across the alarm. Activation left expired work waiting 24 hours. It now checks the ledger on resume and requests the next batch in one second.

Two further assertions caught obsolete alarms after renewing a draft and publishing it. Scheduling now rechecks the earliest remaining work while keeping the daily cleanup deadline.

The review then measured the search for the next deadline, which runs after each upload and each publication. SQLite began with every ready picture of the account. With 400 published pictures and one draft it read 814 rows. It now begins with the stages, and the test allows fewer than 40.

### Planted faults for draft lifetime

Each change below was applied separately to production code and restored byte for byte. Each focused Vitest run exited 1 with an assertion failure. The middle column gives the title fragment for `-t` in [media](../../packages/pds/test/member-media.test.ts), [publication](../../packages/pds/test/member-publish.test.ts) or [recovery](../../packages/pds/test/member-recovery.test.ts).

| Planted fault                                             | Test title fragment                     | Assertion that failed                                                                                          |
| --------------------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Keep a draft one millisecond too long                     | collects an unpublished picture         | At expiry the collector reports one deletion.                                                                  |
| Expire one millisecond early                              | collects an unpublished picture         | One millisecond before expiry there are zero deletions and no bucket delete.                                   |
| Lose the reference instead of protecting a published file | keeps a picture published just before   | At the old deadline the collector reports zero deletions.                                                      |
| End withdrawal grace one millisecond early                | keeps full grace after withdrawal       | One millisecond before 48 hours the collector reports zero deletions.                                          |
| Forget the first reference                                | keeps full grace after withdrawal       | Restaging after withdrawal and eviction protects the file through one day plus 48 hours minus one millisecond. |
| Treat unknown pre-upgrade history as unused               | migrates unknown file history           | Renewal preserves a one-day stage and a three-day file deadline.                                               |
| Use the earliest stage for a shared file                  | renews the full draft lifetime          | Both stages report the later expiry as the file deadline.                                                      |
| Let a stage outlive its file by a millisecond             | exact deadline with publication first   | Publication at the file deadline returns `MediaStageExpired`.                                                  |
| Accept a stage at its exact expiry                        | exact deadline with publication first   | The transaction returns `MediaStageExpired` before collection.                                                 |
| Skip the second file lookup after collection              | exact deadline with collection first    | Publication returns `MediaNotFound` after collection during verification.                                      |
| Let an old claim win after renewal and publication        | rejects a stale draft claim             | The old inventory entry cannot be claimed.                                                                     |
| Set the upload alarm a millisecond late                   | wakes at the first draft deadline       | The alarm equals the one-hour deadline exactly.                                                                |
| Reschedule an empty account every second                  | wakes at the first draft deadline       | The next alarm after deletion is 24 hours away.                                                                |
| Leave the rest of a backlog for the next day              | drains a stopped account                | The next turn is scheduled within one second.                                                                  |
| Increase the batch size by one                            | drains a stopped account                | Two of three stages remain after the first turn with a limit of one.                                           |
| Ignore a pending claim after eviction                     | finishes a claimed draft after eviction | The bucket no longer contains the exact key after the alarm.                                                   |
| Add deleted bytes to the charge                           | drains a stopped account                | All four usage counters return to zero.                                                                        |
| Keep the object charge after deletion                     | drains a stopped account                | The object count falls from three to two after the first turn.                                                 |
| Accept 3,599 seconds                                      | rejects invalid draft seconds           | Snapshot validation throws `Invalid member media limit`.                                                       |
| Leave the lifetime out of the proof                       | rejects invalid draft seconds           | A Worker with 3,601 seconds and an account with 3,600 return HTTP 503.                                         |
| Apply an implicit one-hour lifetime                       | keeps the daily alarm and original      | Omission preserves the 24-hour stage and 72-hour file deadline.                                                |
| Initialize restored files as unused                       | records signed references for both      | Both the existing draft and the newly restored file have a stored reference history.                           |
| Skip scheduling when resuming                             | waits while paused and wakes            | After four days paused the next alarm is one second away.                                                      |
| Retain a superseded wake after renewal                    | renews the full draft lifetime          | The alarm matches the earliest remaining stage expiry.                                                         |
| Leave the old wake after publication                      | keeps a picture published just before   | With the only stage consumed, the next alarm is later than its old deadline.                                   |

### Offline checks for draft lifetime

The base is PR 29 at `6dd2ef2`, 88 commits ahead of Cirrus PDS 0.20.2 at `758b7bd8b8df0791cbfca164e264b5eed9822e53`. Node 26.15.1 and pnpm 11.24.0 produced a PDS entry with SHA-256 `b9d247867fc052a16375d1dea67c17f5d77ef0a56264b26a7cc2ac7748555160`. The built declaration exposes `maxDraftSeconds?: number`.

Ran serially with `CI=true npm_config_offline=true pnpm_config_offline=true pnpm_config_workspace_concurrency=1 VITEST_MAX_WORKERS=1 WRANGLER_SEND_METRICS=false`, temporary npm and Wrangler directories, a Node preload refusing external HTTP fetches and a macOS sandbox restricting outbound connections to loopback and local sockets.

| Check                                                                                                                                       | Exit | Result                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ---: | ---------------------------------------------------------------- |
| `pnpm build`                                                                                                                                |    0 | Workspace build                                                  |
| `pnpm check`                                                                                                                                |    0 | Package validation                                               |
| `pnpm test`                                                                                                                                 |    0 | 1,342 passed, including 742 PDS and 172 PDS CLI tests            |
| `pnpm --dir packages/pds exec vitest run test/member-media.test.ts test/member-publish.test.ts test/member-recovery.test.ts --maxWorkers=1` |    0 | 183 passed                                                       |
| `pnpm knip`                                                                                                                                 |    0 | Existing Vite ignore hint and Node deprecation warning           |
| `pnpm --dir packages/pds exec tsc --noEmit --pretty false`                                                                                  |    2 | Eight existing source diagnostics                                |
| `pnpm --dir packages/pds exec tsc --noEmit -p test --pretty false`                                                                          |    2 | 44 existing test diagnostics                                     |
| `diff -u` for each compiler log                                                                                                             |    0 | Both identical to the logs taken before changing production code |
| `pnpm exec prettier --check` on all 13 changed paths                                                                                        |    0 | Code, fixtures, tests, changeset and documentation               |
| `git diff --check`                                                                                                                          |    0 | No whitespace errors                                             |

The workspace tests logged 230 workerd exceptions, including deliberate RPC refusals and failed SQL reads, and the existing RPC disposal warning. Vitest reported no unhandled errors. Tests used synthetic accounts, fake clocks, local object eviction and fixture storage. No browser, end-to-end suite, external service, real installation, hosted alarm timing or live bucket was checked. No Dwelling file or consumer pin changed.
