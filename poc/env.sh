POC_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd) || return
POC_MISTL=${MISTL_BIN:-"$POC_DIR/../../mistl/target/debug/mistl"}

a() { "$POC_MISTL" --state-dir "$POC_DIR/state" --instance A --no-tray "$@"; }
b() { "$POC_MISTL" --state-dir "$POC_DIR/state" --instance B --no-tray "$@"; }
