# @coywolf/den

[Original CIRRUS release history](CHANGELOG.cirrus.md) predates Den’s independent versioning.

## 0.1.0

### Minor Changes

- Host an AT Protocol repository on Cloudflare Workers with the `pds` CLI. Standalone mode supports R2 media and optional Spaces. Member mode requires a trusted host and excludes blobs and Spaces.

- When several accounts request the same OAuth permission set at once, each requesting account now updates its own cache. The accounts still share a single lookup while that request is in progress. No configuration change is needed.

- Den now uses Coywolf’s npm scope. For a source integration, change the PDS import to `@coywolf/den` and the provider and spaces imports to `@coywolf/den-oauth-provider` and `@coywolf/den-spaces`. Rebuild from one revision and refresh the consumer lockfile. The `pds` command stays the same. Health responses now prefix the version with `den`. The Den updater only handles Den projects and writes its guide to `.den/UPGRADE.md`.

- Clients can discover the sign-out endpoint from the PDS. Service requests with invalid account credentials now fail. Sign in again if a client reports an expired session. Public requests without credentials remain available. Service requests send only the supported headers and refuse unexpected redirects.

- Clients can describe a repository by its current handle or DID. The response now includes the PDS service endpoint.

- A stalled subscription now closes so the reader can reconnect from its last received cursor. If a single update exceeds the stream limit, the reader needs a fresh repository snapshot. Other readers keep receiving updates. On runtimes without a queued-byte counter, a connection may need to reconnect after receiving 1 MiB. No configuration changes are required.

- A directory host can retire one interrupted authorization without signing out other sessions. Upgrade the PDS and OAuth provider together. Existing installations need no configuration changes. The account object upgrades its tables automatically. If you opt in, call `registerMemberGrant` from the trusted Worker after validating the callback. Keep its receipt in private storage before exchanging the code. Call `retireMemberGrant` with that receipt to cancel the pending code or its current token pair. Keep both calls private. Earlier connections have no receipt.

- Hosts with an account directory can now route each request to its own repository and OAuth issuer. An inconsistent account selection fails before the server returns a member's data. The new entry is opt-in and excludes blob storage and Spaces. Existing single-account installations need no configuration or data changes.

- A trusted host can now fetch a timeline or notification page for an active member without waking the member's account object. Existing installations require no changes. To opt in, call `pollMemberAppView` only from your private scheduler. Supply the current member, page and an authorization function that verifies the complete public scope against current primary state on every call. Keep this feature off if the host cannot independently confirm the member, signing key and permission epoch. Continue using the existing client routes for delegated access.

- Deactivating a directory member closes that member’s subscription streams and pauses new subscriptions until reactivation. Other members keep their connections. Hosts using a member directory should stop new requests and call `repo().deactivateAccount()` on the matching account object before removing its binding. Existing single-account installations need no changes.

- Each pushed authorization request accepts one decision. Restart authorization after an interrupted save. Custom OAuth storage adapters must implement `consumePAR(requestUri, clientId)` as an atomic take of one matching unexpired request, returning its data or null. The built-in stores already implement this operation.

- Relay checks now keep separate deadlines for each account and each relay across restarts. Ordinary writes still check for readers at most every five minutes and request a crawl at most hourly. Both paths respect longer Retry-After delays. Relay requests no longer follow redirects. Use the final relay URL in RELAYS.

  Existing installations need no new bindings or scheduled jobs. Operators who independently detect missed delivery can call retryRelay(env, origin) from a trusted Worker job. Use a configured relay origin, check the returned state and wait until nextAt before another attempt. Stop on pending and reconcile the interrupted attempt first. Check receipt independently even after an accepted request. Keep this hook off public routes.

- When two apps request permissions at the same time, a slow lookup can no longer replace a newer cached definition for that account. Separately configured resolvers also keep their results separate. No configuration or database changes are required.

- Conditional edits with `putRecord` now return `InvalidSwap` if the record or repository has changed. A client can send `swapRecord: null` to create a record only when the key is unused. Unconditional writes continue to work without configuration changes.

  Create, delete and batch writes also honor the expected repository head. Deleting with a record condition requires the current record identifier.

- The PDS now uses the account selected for each request to sign service and Spaces tokens. It also checks that the configured private and public signing keys match. Existing installations with matching keys need no configuration changes.

  The PDS now checks required bindings on each request. After changing account settings, request `/xrpc/_health` on the PDS host. If you receive “Invalid account configuration”, check the required bindings. If signed service requests fail, check that `SIGNING_KEY` and `SIGNING_KEY_PUBLIC` belong to the same account and key generation. Keep the private key secret.
