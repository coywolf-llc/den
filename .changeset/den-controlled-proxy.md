---
"@coywolf/den": patch
---

A trusted Worker can budget and cancel a member's XRPC proxy traffic. Call `fetchMember(request, { ...member, PROXY: { transport, signal } }, ctx)` with a fresh selection for this request. Both options are optional. Omit them to keep native proxy behavior.

Pass the job's abort signal. In `transport(request)`, check the finished request against the approved destinations, methods and remaining budget. Refuse by throwing before sending. Otherwise send it once unchanged, honor `request.signal`, never follow redirects and return the response. Count DID and feed lookups separately. Den stops a controlled feed request if resolution fails. The 12-second proxy deadline covers lookups, signing, headers and reading the response. Bound the body you consume and cancel it on early exit. Keep these options private and independent of client input.
