---
"@getcirrus/oauth-provider": minor
"@getcirrus/pds": patch
---

Each pushed authorization request accepts one decision. Restart authorization after an interrupted save. Custom OAuth storage adapters must implement `consumePAR(requestUri, clientId)` as an atomic take of one matching unexpired request, returning its data or null. The built-in stores already implement this operation.
