# TC Guild

TC Guild is a peer-to-peer marketplace for AI Networks. Phase 1 covers publishing offers, signing agreements, delivering the provider’s Room ID to the contracting consumer, and trying a model in chat.

## Architecture

- Preact, Vite, and TypeScript power the app. mistseed manages the shared Mist node, signaling, room subscriptions, and same-origin leaf DID. Optional mistl pairing adds a verified root DID for display. The leaf DID owns offers and signs agreements.
- The same-origin `user-profile` topic shares the CID of the signed `tc:profile` record. The public Guild room synchronizes verified profiles and Signed Envelope v2 offers. The app retains deleted offer IDs as tombstones.
- mistsign verifies both parties’ signatures and binds the terms to the signed offer snapshot. Guild authenticates peers with Peer Envelope v2 and sends signed, encrypted contract and Room ID messages directly to the intended peer.
- `src/ui` contains the app shell, first-run sample and guide, marketplace views, and the General, AI connection, and MCP settings tabs. The theme and reduced-motion styles in `src/styles.css` also apply to mistai components.
- Settings → AI connection uses mistai’s `LlmSettings` and the shared `tc-shared-llm-config-v1` store for API and AI Network connections. Sharing controls model serving for the current browser tab. Agreement chat uses a session-only model picker and a dedicated mistai client for discovery, status and chat history. Its Room ID stays out of public records, the shared bus, and shared LLM settings.
- `src/lib/agent-tools` exposes Guild’s market operations through mistlib-mcp on the mistseed node. It projects tool results from the market without private Room IDs, signed agreement bundles or shared credentials.
- The app declares its integrations in `tc-app-manifest:tc-guild`. The PWA opens under the configured deployment base.

## MCP Gateway

Turn on MCP in Settings → MCP. Start the mistl daemon with `mistl daemon start` and enable its external network with `mistl network on` if needed. Run `mistl mcp pair`, enter the one-time code in Guild, and approve the origin and the `tc-guild` tool catalog in the CLI.

| Risk | Tools |
| --- | --- |
| Read | `offer.list` (keyword and tag), `offer.get`, `agreement.list`, `request.list` |
| Write | `offer.create`, `offer.update` |
| Destructive | `request.approve`, `request.reject` |

Write and destructive tools are disabled by default. Enable **Publish write tools** and approve the changed catalog with the applicable gateway grant (`--write` and, for request decisions, `--destructive`). Guild asks for confirmation on each write. Offer updates require the current revision. Set a new offer’s Room ID in the Guild editor. Approval sends it to the contracting consumer through Guild’s private delivery channel.

Both parties need to be online for delivery. Anyone who knows the Room ID can connect directly. Durations and request limits are displayed terms. Billing, reputation, cross-device restoration, and Vault remain outside Phase 1.

See the [Japanese README](README.ja.md) for setup, the two-profile walkthrough, verification, and deployment.

The bundled web wrapper is built from the upstream `0.3.1-beta.7` source, which declares mistlib `0.8.0-beta.6` as its peer dependency. [Upstream release source](https://github.com/tik-choco-lab/mistlib-examples/tree/d93686de7c692aef7396d89d1913c014b87c25fa/wrappers/web)
