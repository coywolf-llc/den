---
"@coywolf/den": minor
"@coywolf/den-oauth-provider": minor
"@coywolf/den-spaces": minor
"@coywolf/den-space-conformance": minor
"@coywolf/create-den": minor
"@coywolf/upgrade-den": minor
---

Den now uses Coywolf’s npm scope. For a source integration, change the PDS import to `@coywolf/den` and the provider and spaces imports to `@coywolf/den-oauth-provider` and `@coywolf/den-spaces`. Rebuild from one revision and refresh the consumer lockfile. The `pds` command stays the same. Health responses now prefix the version with `den`. The Den updater only handles Den projects and writes its guide to `.den/UPGRADE.md`.
