---
"@getcirrus/pds": patch
---

A stalled subscription now closes so the reader can reconnect from its last received cursor. If a single update exceeds the stream limit, the reader needs a fresh repository snapshot. Other readers keep receiving updates. On runtimes without a queued-byte counter, a connection may need to reconnect after receiving 1 MiB. No configuration changes are required.
