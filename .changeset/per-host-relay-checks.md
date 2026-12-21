---
"@getcirrus/pds": patch
---

When several PDS hosts share a Worker, a write on one host no longer delays relay checks for the others. The five-minute subscriber check and hourly crawl request limits now apply to each host separately within an isolate. No configuration change is needed.
