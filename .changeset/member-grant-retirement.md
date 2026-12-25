---
"@coywolf/den": patch
"@coywolf/den-oauth-provider": patch
---

A directory host can retire one interrupted authorization without signing out other sessions. Upgrade the PDS and OAuth provider together. Existing installations need no configuration changes. The account object upgrades its tables automatically. If you opt in, call `registerMemberGrant` from the trusted Worker after validating the callback. Keep its receipt in private storage before exchanging the code. Call `retireMemberGrant` with that receipt to cancel the pending code or its current token pair. Keep both calls private. Earlier connections have no receipt.
