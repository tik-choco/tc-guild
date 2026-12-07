# Starts the provider agent against the sample provider (`a` in env.sh).
# usage (from poc/, after the README steps up to `a network on` and `a ai.providers`):
#   . ./env.sh; PROVIDER_DID=<the DID shown on the provider's Guild profile> bash enforce.sh
# Needs `npm run agent:build` first. Tokens go to owner-only files under state/ (ignored by Git), never to the command line.
POC_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd) || exit
. "$POC_DIR/env.sh" || exit
umask 077
mkdir -p "$POC_DIR/state" || exit

a authz mode ai allowlist || exit
a authz token create guild-agent --scope manage --json | tr -d '"[:space:]' > "$POC_DIR/state/agent-manage.token" || exit
[ -s "$POC_DIR/state/agent-bridge.token" ] || openssl rand -hex 16 > "$POC_DIR/state/agent-bridge.token" || exit

GUILD_AGENT_SERVICE_URL=$(a daemon status | grep -o 'http://127.0.0.1:[0-9]*' | head -1) || exit
export GUILD_AGENT_SERVICE_URL
export GUILD_AGENT_MANAGE_TOKEN_FILE="$POC_DIR/state/agent-manage.token"
export GUILD_AGENT_BRIDGE_TOKEN_FILE="$POC_DIR/state/agent-bridge.token"
export GUILD_AGENT_PROVIDER_DID="${PROVIDER_DID:?set PROVIDER_DID to the DID shown on the provider Guild profile}"
export GUILD_AGENT_STATE="$POC_DIR/state/agent-state.json"
# Set GUILD_AGENT_ORIGIN to the origin that serves Guild (for example http://localhost:5173) so the browser may call the agent.
echo "Paste the contents of state/agent-bridge.token into Guild (Settings -> Provider agent)."
exec node "$POC_DIR/../dist-agent/provider-agent.mjs"
