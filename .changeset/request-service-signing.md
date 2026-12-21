---
"@getcirrus/pds": patch
---

The PDS now uses the account selected for each request to sign service and Spaces tokens. It also checks that the configured private and public signing keys match. Existing installations with matching keys need no configuration changes.

The PDS now checks required bindings on each request. After changing account settings, request `/xrpc/_health` on the PDS host. If you receive “Invalid account configuration”, check the required bindings. If signed service requests fail, check that `SIGNING_KEY` and `SIGNING_KEY_PUBLIC` belong to the same account and key generation. Keep the private key secret.
