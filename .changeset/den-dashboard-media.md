---
"@coywolf/den": patch
---

Pressing `a` in `pds dashboard` now checks imported media before it activates the account. If every file is readable, press `a` again to activate, as before. If files are missing or the check fails, the dashboard shows a warning and asks "Activate anyway? [y/N]". Press `y` to continue. Any other key leaves the account inactive.

The check reads every imported file, so it can take minutes for a large account. It needs the updated Den Worker. Against an older Worker it reports that media could not be checked and asks the same question. If you continue with media missing, keep the previous server and the original media.
