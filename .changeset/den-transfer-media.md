---
"@coywolf/den": patch
---

Migration now reads each referenced image or video at the destination and checks its content ID. A staged upload alone no longer counts as a completed transfer. An incomplete transfer exits unsuccessfully and leaves out the instructions for switching accounts.

For migrations, update the destination Den Worker before using the updated CLI. `pds migrate` checks this before it resets or imports anything. Against an older Worker it stops with nothing changed and names this step. Keep the source and original media until verification finishes. Run `pds migrate` again on an inactive destination to retry unavailable files. If you use `com.atproto.repo.listMissingBlobs` directly, follow the cursor even when a page is empty. Each request checks up to 16 distinct files. Verification reads the full contents and adds storage reads.
