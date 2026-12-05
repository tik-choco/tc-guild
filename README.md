# TC Guild

TC Guild is a peer-to-peer marketplace for AI Networks. Phase 1 covers publishing offers, signing agreements, delivering the provider’s Room ID to the contracting consumer, and trying a model in chat.

## Architecture

- Preact, Vite, and TypeScript power the app. mistseed manages the shared Mist node, signaling, room subscriptions, and same-origin leaf DID. Optional mistl pairing adds a verified root DID for display. The leaf DID owns offers and signs agreements.
- The same-origin `user-profile` topic shares the CID of the signed `tc:profile` record. The public Guild room synchronizes verified profiles and Signed Envelope v2 offers. The app retains deleted offer IDs as tombstones.
- mistsign verifies both parties’ signatures and binds the terms to the signed offer snapshot. Guild authenticates peers with Peer Envelope v2 and sends signed, encrypted contract and Room ID messages directly to the intended peer.
- mistai’s `LlmSettings` uses the shared `tc-shared-llm-config-v1` store. Agreement chat uses a separate mistai client with in-memory discovery and history. Its Room ID stays out of public records, the shared bus, and shared LLM settings.
- The app declares its integrations in `tc-app-manifest:tc-guild`. The PWA opens under the configured deployment base.

Both parties need to be online for delivery. Anyone who knows the Room ID can connect directly. Durations and request limits are displayed terms. Billing, reputation, cross-device restoration, Vault, and MCP remain outside Phase 1.

See the [Japanese README](README.ja.md) for setup, the two-profile walkthrough, verification, and deployment.
