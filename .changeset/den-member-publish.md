---
"@coywolf/den": minor
---

Members with `MEDIA` can publish staged JPEG and PNG pictures in records. This supersedes the private upload release's refusal of native record publication. Picture imports remain closed. Standalone projects and members without `MEDIA` need no changes.

For members enrolled in private uploads, deploy the Worker and account object together. Keep the bucket private, keep the same account IDs and namespace, and configure the separate file origin before allowing publication. Den adds the managed reference columns and indexes on first access. No Wrangler migration command is needed.

1. Send **all** create, put, batch and delete operations for these members through `fetchMember` with DPoP and a live grant registered with `registerMemberGrant` for `MEDIA.clientId`. Request the appropriate repo actions and explicit image permissions, for example `atproto repo:app.bsky.feed.post blob:image/*`. Put needs create and update. Static credentials, session credentials and the original private record methods cannot perform managed writes.
2. Limit each picture to 1,000,000 bytes in these lexicons, even if the private upload allowance is larger. Use at most four images in a post. Use the exact blob returned by upload. A live public reference in this account can be reused without staging. Otherwise renew the 24-hour stage before sending an older draft.
3. To identify a particular draft attachment in a write, pass `fetchMember(request, { ...configured, MEDIA_INTENTS: { [cid]: intent } }, ctx)`. Use the trusted upload intent. When only one stage is live Den can select it automatically. With several and no selection Den leaves the leases intact. Reuse of a public picture leaves draft stages alone.
4. Keep the draft on `MediaStageExpired`. Upload the approved bytes again and retry with fresh proof. On `MediaNotFound`, reconcile the missing CID with the upload record. On an unavailable result or lost reply, verify the signed repository at the intended URI and revision before retrying. Supply stable record keys and use swap conditions for replacements and deletes.
5. Continue scheduling `collectMemberMedia`. The last removal ends public access immediately. The private copy stays charged for 48 hours after the later of final reference removal and stage expiry.

Do not enable this feature over an existing repository created without the option. An older writer or an unverified import closes publication and collection. Keep the files and original signed archive for verified private recovery.
