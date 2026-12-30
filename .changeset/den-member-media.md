---
"@coywolf/den": minor
---

Managed members can opt into private JPEG and PNG uploads. Publication remains disabled. A record or archive containing a picture is refused with `MediaPublicationClosed`. Standalone projects and members without this option need no changes.

To use private uploads for a new member, bind a private R2 bucket to the Worker. Reuse an existing private binding or add an entry like this to `wrangler.jsonc`, substituting your own bucket name. Keep public access and automatic deletion off for `den-at/v1/`. Never pass the ordinary `BLOBS` binding to member mode.

```json
{
	"r2_buckets": [
		{ "binding": "PRIVATE_MEDIA", "bucket_name": "your-private-bucket" }
	]
}
```

Import `createMemberMediaStorage`, `memberObjectId`, `fetchMember` and `collectMemberMedia` from `@coywolf/den`. Independently construct this configuration for the selected member in the Worker and in the account object before calling `super`. Keep the namespace label and its bucket mapping permanent. Use the approved client's ID and supply all six limits. The values below illustrate one policy.

```ts
const MEDIA = {
	storage: createMemberMediaStorage(
		bindings.PRIVATE_MEDIA,
		"private-v1",
		memberObjectId(member, member.MEMBER.id),
	),
	policy: 1 as const,
	clientId: "https://client.invalid/metadata.json",
	limits: {
		maxFileBytes: 2_000_000,
		maxPixels: 32_000_000,
		maxBytes: 268_435_456,
		maxObjects: 2048,
		maxStages: 16,
		collectionLimit: 20,
	},
};
const configured = { ...member, MEDIA };
```

Use positive whole numbers up to 2,000,000 bytes per picture, 32,000,000 pixels, 1 TiB per member, 1,000,000 objects, 16 stages and 20 items per collection pass respectively. Only `maxBytes` and `maxObjects` also accept `"unlimited"` and can change on each request. Restart the object with matching settings after changing any of the other four limits. Keep the option in place after enrollment. Existing repositories remain closed until private re-import and verification become available.

Register the member grant with `registerMemberGrant` before code exchange. Require DPoP and an explicit matching permission such as `blob:image/*` or `blob?accept=image%2Fpng`. The `transition:generic` scope alone is insufficient.

Some valid pictures are refused, including files written by a browser canvas. The host must strip unsupported metadata or re-encode the picture before approving its bytes.

- Use a single-scan baseline JPEG. Den refuses progressive JPEG, restart markers, EXIF, ICC profiles, comments and embedded thumbnails.
- Use a non-interlaced PNG. Den refuses interlacing, text, palette transparency via `tRNS`, gamma information (`gAMA`), color profiles (`iCCP`) and camera metadata (`eXIf`). Only `sRGB` and `pHYs` are allowed as optional metadata before image data. Use an alpha channel to preserve transparency.

For `com.atproto.repo.uploadBlob`, pass `fetchMember(request, { ...configured, MEDIA_APPROVAL: { cid, intent } }, ctx)`. Derive `cid` from the approved bytes as a raw SHA-256 CID. Use a stable private identifier for each draft attachment, 1–128 letters, digits, underscores or hyphens. Obtain both values from trusted host state.

After a timeout or lost answer, retry with fresh proof, the same bytes and the same intent. Den verifies an existing copy or repeats the conditional write when storage confirms absence. This does not charge the member twice. An interrupted write can block a different picture for 15 seconds. Its bytes and object still count until deletion.

Retain the draft and re-upload to renew its 24-hour stage. Expired stages stop counting toward `maxStages` immediately. Schedule `await collectMemberMedia(configured)` for one member per turn. Check the returned `failed` count and retry failures. After 48 further hours, collection can delete unreferenced files and abandoned writes, including missing or damaged copies. It uses the account tables without reading pictures. Space is released only after storage confirms the delete.
