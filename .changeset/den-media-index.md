---
"@coywolf/den": patch
---

Den now completes the media list of a repository that an earlier version imported. Records written before 2023 can name an image by its content ID alone, and the earlier importer left those images out of the list. `pds migrate`, `pds status` and `pds activate` could then report a complete transfer while those images were missing.

The first status or media check after the update reads the stored repository once and adds the missing entries. Your records and stored files are not changed.

If you imported a repository with an earlier version, do this after you deploy the updated Worker:

1. Run `pds status`. It now counts the older images.
2. If it reports missing media and the account is not active yet, run `pds migrate`. It transfers the files that are still missing.
3. If it reports missing media and the account is already active, keep the previous server and your original media. No Den command copies media into an active account yet.
