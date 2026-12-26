---
"@coywolf/den": patch
---

`pds status` now fails when the account is active and imported media is missing. It marks the media line as failed, ends with "Some checks failed!" and exits with status 1. Before, it ended with "All checks passed with warnings." and status 0.

While the account is still inactive, missing media stays a warning, and the line now names `pds migrate` as the command that transfers the missing files.

If a script or monitor runs `pds status`, expect exit status 1 for an active account with missing media. Keep the previous server and the original media until `pds status` passes.
