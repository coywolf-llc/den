---
"@coywolf/den": patch
---

A trusted scheduler can now call `pollMemberAppView(member, page, authorize, { transport, signal })`. Both options are optional. Existing callers can keep the three-argument call.

Supply the parent job's `AbortSignal` as `signal`. To control delivery, supply a trusted `transport(request)` that sends the finished request once, unchanged, honors `request.signal` and returns a `Promise<Response>`. Never follow redirects or take transport settings from a client. Den keeps the destination and signing key.

Check the member's current authority on each page. The second argument to `authorize` is the operation's signal. Pass it to any work the check starts. Authorization, signing, headers and reading the response share a 12-second deadline. Bound and validate the body as you read it, and cancel any body you stop reading.
