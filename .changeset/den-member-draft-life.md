---
"@coywolf/den": minor
---

Managed members can set a total lifetime for uploads that no signed record has ever named. Without this option, nothing changes. A stage lasts 24 hours, followed by 48 hours of grace, and the host schedules collection.

To expire unused uploads after about one day, add `maxDraftSeconds: 86_400` to the existing `MEDIA.limits` in both the Worker and the account object. Restart the object with matching settings whenever you change this limit. Use a whole number of seconds from 3,600 through 259,200 inclusive. Invalid values reject the configuration. Den upgrades storage automatically.

The stage expires at the deadline, with no additional grace. Re-uploading renews the full time. When drafts share a picture, the last stage to expire determines when Den can remove it. The account alarm runs bounded collection, and the host can still call `collectMemberMedia`. Pauses, pending writes, backlogs and storage failures can delay physical removal.

Once a signed record names the picture, it keeps the usual 48 hours of grace after the last reference or stage ends, even if the picture is staged again. Files with unknown history from before the upgrade and files restored from a repository keep the usual rules.
