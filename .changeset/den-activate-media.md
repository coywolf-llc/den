---
"@coywolf/den": patch
---

`pds activate` no longer ends as a finished migration when you activate while imported media is missing. It still asks before it activates over a failed check, and `--yes` still skips the question. The account is then live, but the command says how many files are missing, ends with "Account activated with failed checks." and exits with status 1.

If a script runs `pds activate --yes`, treat exit status 1 as an account that is live with media missing, and keep the previous server and the original media. Pressing `a` in `pds dashboard` and calling `com.atproto.server.activateAccount` directly still activate without any check, so run `pds status` first.
