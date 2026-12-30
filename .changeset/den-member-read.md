---
"@coywolf/den": minor
---

Managed `getBlob` redirects public pictures to the host's file origin. Managed `listBlobs` returns distinct public CIDs in order, with the last CID as its cursor. Standalone projects and members without `MEDIA` need no changes.

For enrolled accounts, provide a separate, cookie-free HTTPS origin. Set the same canonical origin on the independently resolved Worker and account configurations. Omit the trailing slash, path and query.

```ts
const configured = {
	...member,
	MEDIA: { ...media, origin: "https://pictures.invalid" },
};
```

1. Route `GET /xrpc/com.atproto.sync.getBlob?did=…&cid=…` on that origin to your private handler. Substitute your own origin above. Require its exact host, one DID and one CID, reject ranges and resolve the active member by DID from the primary directory. Enforce your request, bandwidth and concurrency limits. Keep the underlying bucket inaccessible to the public.
2. Import `readMemberPicture` from `@coywolf/den`. Call `await readMemberPicture(configured, cid, authorize)`. Supply an async `authorize(signal)` that freshly confirms the same member, DID, key generation and active directory entry on each call. Honor cancellation. Return false for a denial and throw on an unavailable check. Den calls it before and after reading the object and checks the account's public reference on both sides as well.
3. Serve the returned `bytes` with `Content-Type` from `mimeType`, `Content-Length` from `size`, `Content-Disposition: attachment`, `Content-Security-Policy: sandbox` and `X-Content-Type-Options: nosniff`. Return an empty 404 for null and a 503 on rejection. Set `Cache-Control: no-store` on every answer. Disable caching on both origins, purge any earlier cached responses and never reuse a previous authorization for a 304.
4. Delete or edit away every public reference to withdraw a picture, or deactivate the account. If local policy requires hiding a single post while deletion is pending or fails, close the affected routes at the host until withdrawal is confirmed. A redirect grants no lasting permission. Previously downloaded copies cannot be recalled.
