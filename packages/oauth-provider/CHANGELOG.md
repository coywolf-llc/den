# @coywolf/den-oauth-provider

[Original CIRRUS release history](CHANGELOG.cirrus.md) predates Den’s independent versioning.

## 0.1.0

### Minor Changes

- Provide AT Protocol OAuth authorization, proof-of-possession tokens and session management for Den. Use the provider and server from the same tested revision.

- A directory host can retire one interrupted authorization without signing out other sessions. Upgrade the PDS and OAuth provider together. Existing installations need no configuration changes. The account object upgrades its tables automatically. If you opt in, call `registerMemberGrant` from the trusted Worker after validating the callback. Keep its receipt in private storage before exchanging the code. Call `retireMemberGrant` with that receipt to cancel the pending code or its current token pair. Keep both calls private. Earlier connections have no receipt.

- Each pushed authorization request accepts one decision. Restart authorization after an interrupted save. Custom OAuth storage adapters must implement `consumePAR(requestUri, clientId)` as an atomic take of one matching unexpired request, returning its data or null. The built-in stores already implement this operation.
