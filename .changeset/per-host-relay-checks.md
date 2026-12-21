---
"@getcirrus/pds": patch
---

Relay checks now keep separate deadlines for each account and each relay across restarts. Ordinary writes still check for readers at most every five minutes and request a crawl at most hourly. Both paths respect longer Retry-After delays. Relay requests no longer follow redirects. Use the final relay URL in RELAYS.

Existing installations need no new bindings or scheduled jobs. Operators who independently detect missed delivery can call retryRelay(env, origin) from a trusted Worker job. Use a configured relay origin, check the returned state and wait until nextAt before another attempt. Stop on pending and reconcile the interrupted attempt first. Check receipt independently even after an accepted request. Keep this hook off public routes.
