---
"@coywolf/den": patch
"@coywolf/den-oauth-provider": patch
---

You can set a fixed end for OAuth connections. Omit the setting to keep the existing rolling 90-day refresh lifetime. No database migration is needed.

To enable a seven-day maximum, add `"OAUTH_MAX_GRANT_SECONDS": 604800` to the `vars` object in `wrangler.jsonc`. Use a number of whole seconds of at least 3600. For managed members, supply the same number in the trusted Worker and account object bindings. If you construct `ATProtoOAuthProvider` directly, pass `maxGrantSeconds: 604800`. Custom stores must implement atomic `commitGrant` and preserve the opaque refresh token and both timestamps exactly.

Ask users with rolling connections to authorize again when you enable the setting. Their original start times cannot be verified. A new grant starts at first token issue. Renewal can shorten its end. Raising or removing the setting does not extend an existing fixed grant.

If your client needs the deadline, read `den_grant_expires_at_ms` (Unix milliseconds) from the token endpoint on issue and renewal while the setting is enabled. Save it before a client library discards unknown fields. Use `expires_in` for the remaining access lifetime in whole seconds. At the grant deadline, request a new authorization.
