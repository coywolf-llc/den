---
"@getcirrus/pds": patch
---

A trusted host can now fetch a timeline or notification page for an active member without waking the member's account object. Existing installations require no changes. To opt in, call `pollMemberAppView` only from your private scheduler. Supply the current member, page and an authorization function that verifies the complete public scope against current primary state on every call. Keep this feature off if the host cannot independently confirm the member, signing key and permission epoch. Continue using the existing client routes for delegated access.
