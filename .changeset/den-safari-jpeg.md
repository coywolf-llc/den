---
"@coywolf/den": patch
---

Managed members can upload JPEG pictures that Safari prepares. Its canvas declares a restart interval and restarts the scan after each row of blocks, and Den refused every such file as `InvalidPicture`. Den now accepts one declared interval with exactly the restarts that the picture size requires, in order. It still refuses a restart without a declared interval, a missing, extra or misplaced restart, an empty part and any other marker in the scan. Limits, stored files and the public interface stay the same.
