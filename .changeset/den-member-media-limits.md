---
"@coywolf/den": minor
---

Hosts using managed pictures can change a member's storage allowance without restarting the account object. Existing numeric settings continue to work. Standalone projects and members without `MEDIA` need no changes.

1. Resolve the member and both current allowances from trusted server settings for each Worker request. Never copy limits from client input. Keep the account namespace private. Supply both settings in `MEDIA.limits` in the Worker and at object startup. Use positive whole numbers up to 1,099,511,627,776 bytes and 1,000,000 files, or the exact string `"unlimited"` for either or both. Missing or invalid settings fail the request.
2. Keep the client, policy, storage placement, file origin, picture size, pixels, stages and collection limit matched on both sides. For example, to remove the byte allowance while keeping a file count limit, pass the following limits in the selected member's `MEDIA` when calling `fetchMember`.

   ```ts
   const limits = {
   	...media.limits,
   	maxBytes: "unlimited" as const,
   	maxObjects: 8192,
   };
   ```

3. For a storage page, authorize access to the selected member first. Import `readMemberMediaUsage` from `@coywolf/den` and call `await readMemberMediaUsage(configured)` with that member's Worker configuration. Use `usedBytes`, `usedObjects`, `activeStages` (unexpired attachment intents) and `pendingDeletes` (claimed files awaiting confirmation). Show usage as unavailable if the call rejects. Never substitute zero.

Each upload uses its own request's settings, even if the administrator changes them during another upload. A lower allowance blocks only new charges. Keep existing reservations and retry a charged upload with the same bytes and intent. Storage stays counted, even with both allowances unlimited, until deletion is confirmed.
