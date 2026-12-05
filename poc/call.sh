# usage: B_API=127.0.0.1:<port> bash call.sh   (port = B の `ai serve start` の openai_base_url)
POC_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd) || exit
room=$(cat "$POC_DIR/room.txt") || exit
response=$(mktemp) || exit
trap 'rm -f -- "$response"' EXIT

curl -s -m 40 -o "$response" -w '%{http_code}' "http://${B_API:?set B_API}/v1/rooms/$room/chat/completions" -H 'content-type: application/json' -d '{"model":"mock-model","messages":[{"role":"user","content":"hi"}]}'
echo " $(head -c 300 "$response")"
echo "mock count: $(curl -s 127.0.0.1:18999/count)"
