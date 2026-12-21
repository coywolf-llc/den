---
"@getcirrus/pds": patch
---

When several accounts request the same OAuth permission set at once, each requesting account now updates its own cache. The accounts still share a single lookup while that request is in progress. No configuration change is needed.
