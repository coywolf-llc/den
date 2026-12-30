---
"@coywolf/den": patch
---

OAuth clients requesting a service token must supply a specific method and audience covered by their RPC grant. Den withholds the token if the grant ends during signing. For AppView and chat, request consent for the exact method at `did:web:api.bsky.app#bsky_appview` or `did:web:api.bsky.chat#bsky_chat` respectively, then pass the bare service DID as `aud` and the method as `lxm` to `com.atproto.server.getServiceAuth`. Renew consent if the existing grant lacks that permission. Static and session credentials keep their previous behavior.
