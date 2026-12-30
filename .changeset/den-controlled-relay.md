---
"@coywolf/den": patch
---

A trusted Worker can control relay requests after writes and during private recovery. Supply a fresh `const row = { ...member, RELAY: { transport, signal, track } }` to `fetchMember(request, row, ctx)` and `retryRelay(row, origin)`. Each option is optional. Keep the configured origins in `RELAYS`. Existing callers can keep their current configuration.

In `transport(request)`, check the destination and budget before sending. Throw to refuse, or send once unchanged with no redirects, honor `request.signal` and return the response. Pass the parent job's signal. After a write, collect the promise passed to `track(work)` and await it before closing the job. This gives one result per claimed or delayed origin. Recovery returns its result directly.

A controlled request that is cancelled, refused or fails without usable headers returns `deferred`. Respect `nextAt` in Unix milliseconds. Recheck delivery independently before retrying. A `requested` result reports an HTTP response, which cannot confirm receipt of an event. Reconcile a pending claim or an unresolved completion independently. Never let an HTTP client supply these controls or invoke private recovery.
