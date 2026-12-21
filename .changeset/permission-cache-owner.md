---
"@getcirrus/pds": patch
---

When two apps request permissions at the same time, a slow lookup can no longer replace a newer cached definition for that account. Separately configured resolvers also keep their results separate. No configuration or database changes are required.
