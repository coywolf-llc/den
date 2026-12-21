---
"@getcirrus/pds": patch
---

Deactivating a directory member closes that member’s subscription streams and pauses new subscriptions until reactivation. Other members keep their connections. Hosts using a member directory should stop new requests and call `repo().deactivateAccount()` on the matching account object before removing its binding. Existing single-account installations need no changes.
