---
"@getcirrus/pds": patch
---

Hosts with an account directory can now route each request to its own repository and OAuth issuer. An inconsistent account selection fails before the server returns a member's data. The new entry is opt-in and excludes blob storage and Spaces. Existing single-account installations need no configuration or data changes.
