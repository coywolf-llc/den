---
"@getcirrus/pds": patch
---

Clients can discover the sign-out endpoint from the PDS. Service requests with invalid account credentials now fail. Sign in again if a client reports an expired session. Public requests without credentials remain available. Service requests send only the supported headers and refuse unexpected redirects.
