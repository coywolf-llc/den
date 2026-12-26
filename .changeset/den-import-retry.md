---
"@coywolf/den": patch
---

Retrying a repository import now keeps the previous inactive copy if the replacement archive is incomplete, belongs to another account or fails during storage. Keep the original archive until the transfer and its media have been verified. An explicit migration reset still clears the destination.
