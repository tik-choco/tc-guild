# TC Guild

TC Guild is a peer-to-peer marketplace for AI Networks. Phase 1 covers publishing offers, signing agreements, delivering the provider’s Room ID to the contracting consumer, and trying a model in chat. Phase 2 enforces an agreement’s term and daily request limit with mistl grants on the provider’s side and shows the recorded usage to both parties in My agreements.

## Architecture

- Preact, Vite, and TypeScript power the app. mistseed manages the shared Mist node, signaling, room subscriptions, and same-origin leaf DID. mistl pairing is optional for browsing and publishing, and required to request an agreement: the paired root DID is the consumer’s contracting party, and the leaf DID signs for it with a delegation. The leaf DID owns offers, signs the provider’s side and is the private-delivery address.
- The shared DID record contains the private key, so it stays in mistlib’s key-value store on this device (`tc-shared-did-identity-v1`). A record in the earlier format is moved at startup, on the device only. If the record cannot be read, Guild uses its own copy; without one it stops instead of creating a new DID.
- The same-origin `user-profile` topic shares the CID of the signed `tc:profile` record. The public Guild room synchronizes verified profiles and Signed Envelope v2 offers. The app retains deleted offer IDs as tombstones.
- mistsign verifies both parties’ signatures and binds the terms to the signed offer snapshot. Guild authenticates peers with Peer Envelope v2 and sends signed, encrypted contract and Room ID messages directly to the intended peer. The channel key combines P-256 ECDH with ML-KEM-768; older Guild versions still connect with P-256 only ([details, in Japanese](docs/private-channel.md)).
- `src/ui` contains the app shell, first-run sample and guide, marketplace views, and the General, AI connection, MCP, and Provider agent settings tabs. The theme and reduced-motion styles in `src/styles.css` also apply to mistai components.
- Settings → AI connection uses mistai’s `LlmSettings` and the shared `tc-shared-llm-config-v1` store for API and AI Network connections. Sharing controls model serving for the current browser tab. Agreement chat uses a session-only model picker and a dedicated mistai client for discovery, status and chat history. Its Room ID stays out of public records, the shared bus, and shared LLM settings.
- `src/lib/agent-tools` exposes Guild’s market operations through mistlib-mcp on the mistseed node. It projects tool results from the market without private Room IDs, signed agreement bundles or shared credentials.
- The app declares its integrations in `tc-app-manifest:tc-guild`. The PWA opens under the configured deployment base.

The build adds a Content Security Policy to `index.html` as a `<meta>` element (`tools/build/csp.ts`). It allows scripts from the same origin and WebAssembly only, so inline scripts and `eval` do not run. mistlib-mcp would normally compile tool schemas with `new Function`, so `tools/build/tool-schemas.ts` generates those validators at build time. The dev server does not apply the policy.

## Publishing an offer

1. In Settings → AI connection, add an API or AI Network connection that can use the models you want to offer. Connections are shared with apps on the same site (origin); connections set up in apps on other sites don’t carry over.
2. Open **New offer**, fill in the title, description, and terms, choose models from the list, and save. Choosing a model from a room you already serve fills in the Room ID automatically. For a model you don’t serve yet, use **Offer this model on AI Network** and confirm to start hosting it while the tab stays open.
3. If you have no connection, or you already serve the model elsewhere (for example with mistl), open **Enter a model ID and Room ID manually** and type them in.

If you leave the form to set up an AI connection, **Back to your offer** returns to what you entered. Unsaved input, including the Room ID, stays in this tab’s memory only and is cleared once the offer is saved.

## MCP Gateway

Turn on MCP in Settings → MCP. Start the mistl daemon with `mistl daemon start` and enable its external network with `mistl network on` if needed. Run `mistl mcp pair`, enter the one-time code in Guild, and approve the origin and the `tc-guild` tool catalog in the CLI.

| Risk | Tools |
| --- | --- |
| Read | `offer.list` (keyword and tag), `offer.get`, `agreement.list`, `request.list` |
| Write | `offer.create`, `offer.update` |
| Destructive | `request.approve`, `request.reject` |

Write and destructive tools are disabled by default. Enable **Publish write tools** and approve the changed catalog with the applicable gateway grant (`--write` and, for request decisions, `--destructive`). Guild asks for confirmation on each write. Offer updates require the current revision. Set a new offer’s Room ID in the Guild editor. Approval sends it to the contracting consumer through Guild’s private delivery channel.

Both parties need to be online for delivery. Anyone who knows the Room ID can connect directly. Billing, reputation, cross-device restoration, and Vault are not covered.

## Access control (Phase 2)

An agreement’s term and daily limit are enforced by the provider’s agent (`tools/provider-agent`), not just displayed. Without a running agent they stay display-only terms, and My agreements says so.

1. **Request.** A consumer must be paired with mistl. The contracting party is the paired mistl (root) DID. The browser key signs for it with a delegation. Without a pairing, the offer page explains why and lists the steps (`mistl daemon start`, `mistl key pair`, enter the code on the profile), and the request button stays disabled.
2. **Grant.** When the agreement is formed, the provider’s tab passes the signed evidence bundle (never the Room ID) to the agent. The agent verifies both signatures, the delegation, the offer snapshot and the terms with mistsign, then calls `PUT /service/v1/grants/ai/{consumer DID}`. `expires_at` is the agreement’s end (formation time plus the offer’s days) and `limits` is `{ period: "day", max_requests: the offer’s daily limit }`. The end comes from the signed agreement, so a retry or restart never extends it. Evidence that fails verification, belongs to another provider, or has an unpaired consumer creates no grant.
3. **Usage.** The agent gets the provider node ID from `/info` and reads `/usage/events` using its `next` cursor. It sums the `requests` of AI inference events tied to the contracted DID, counting each `(provider node ID, seq)` once. When the feed reports a gap, My agreements shows the recorded count as a lower bound and the remainder as unknown.
4. **Report.** The provider’s tab signs the agent’s summary with the provider key and delivers it through Guild’s existing private channel. The consumer accepts it only if it restates the term and limit it can derive from its own signed agreement. Both parties see the end date, today’s usage, what is left today (UTC day) and total usage.
5. **End.** The agent deletes the grant when the term ends, when the provider ends the agreement early, or if the evidence turns out to be a rejection. Deleting is idempotent.

Run the agent on the provider’s machine with mistl in allowlist mode (`mistl authz mode ai allowlist`; the agent never changes the mode):

```sh
npm run agent:build && npm run agent
```

All settings are environment variables, or `*_FILE` paths for secrets: `GUILD_AGENT_SERVICE_URL`, `GUILD_AGENT_MANAGE_TOKEN`, `GUILD_AGENT_PROVIDER_DID`, `GUILD_AGENT_BRIDGE_TOKEN`, and optionally `GUILD_AGENT_ORIGIN`, `GUILD_AGENT_PORT`, `GUILD_AGENT_STATE`, `GUILD_AGENT_INTERVAL_SEC`. Use the listener address from `mistl daemon status` or its `/service/v1` base URL. Only the agent holds the manage token. It sends the token to a loopback Service API by default. In Guild, Settings → Provider agent stores the agent’s URL and bridge token for this DID. Keep a usage or manage token active on the provider throughout the agreement so mistl records the events.

**Transport.** Everything that reaches the consumer uses Guild’s existing private delivery, which is also how reports are sent. Joining the room as a separate mistseed/mistlib node was not chosen: the agent would need its own DID and signing key that the provider authorizes, and that cannot be verified here. The only addition is a loopback HTTP bridge (`127.0.0.1`, bearer token, CORS for the configured origin, Host check) between the provider’s tab and the agent. Signed evidence and cancellations go in; counts come out. Room IDs and the manage token never pass through it.

The grant and usage tests mock the documented Service API v1. Live verification steps are in the [Phase 2 walkthrough](poc/README.md#phase-2-の通し確認未実行).

Limits: grants are per DID for the node’s whole AI, not per model. A browser that joins the room directly through mistai shows the provider only a temporary node ID, so DID-based grants don’t apply and the consumer should connect through mistl. Only the provider can end an agreement early. A refused consumer sees a generic 502; the provider reads the reason from `/usage` and `/grants`. Agreements formed before pairing was required cannot be enforced.

See the [Japanese README](README.ja.md) for setup, the two-profile walkthrough, verification, and deployment.

The bundled web wrapper is built from the upstream `0.3.1-beta.7` source, which declares mistlib `0.8.0-beta.6` as its peer dependency. [Upstream release source](https://github.com/tik-choco-lab/mistlib-examples/tree/d93686de7c692aef7396d89d1913c014b87c25fa/wrappers/web)
