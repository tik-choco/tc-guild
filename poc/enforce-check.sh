# Phase 2: send requests as consumer B and print what the agent counted.
# usage: B_API=127.0.0.1:<port> bash enforce-check.sh [count]     (the agent from enforce.sh must be running)
POC_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd) || exit
bridge=$(cat "$POC_DIR/state/agent-bridge.token") || exit

for _ in $(seq 1 "${1:-1}"); do bash "$POC_DIR/call.sh"; done
sleep "${GUILD_AGENT_INTERVAL_SEC:-15}"
echo "agent summaries:"
curl -s -H "Authorization: Bearer $bridge" "http://127.0.0.1:${GUILD_AGENT_PORT:-18787}/v1/summaries"
echo
