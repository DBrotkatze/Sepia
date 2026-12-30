#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "usage: $0 package_directory port" >&2
  exit 2
fi

package=$(cd "$1" && pwd)
port=$2
if [[ ! $port =~ ^0*[0-9]{1,5}$ ]] || (( 10#$port < 1 || 10#$port > 65535 )); then
  echo "invalid port (expected 1-65535)" >&2
  exit 2
fi
port=$((10#$port))
executable=sepia-gateway
if [[ -f "$package/bin/sepia-gateway.exe" ]]; then
  executable=sepia-gateway.exe
fi
if [[ ! -f "$package/LICENSE" || ! -f "$package/frontend/THIRD_PARTY_NOTICES.md" || ! -f "$package/frontend/dist/index.html" ]]; then
  echo "package is missing LICENSE, third-party notices or console assets" >&2
  exit 1
fi
if [[ ! -x "$package/bin/$executable" || ! -f "$package/bin/$executable" ]]; then
  echo "package is missing the gateway executable" >&2
  exit 1
fi

# Probe the gateway's exact address so dual-stack listeners are caught too.
if command -v python3 >/dev/null 2>&1; then
  python3 - "$port" <<'PY'
import socket
import sys

port = int(sys.argv[1])
try:
    socket.create_server(("127.0.0.1", port)).close()
except OSError as error:
    sys.exit(f"port {port} unavailable on 127.0.0.1: {error}")
PY
# The minimal release test images only guarantee Bash and curl.
elif (: >"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
  echo "port $port already in use on 127.0.0.1" >&2
  exit 1
fi

runtime=$(mktemp -d)
pid=
cleanup() {
  status=$?
  if [[ -n "$pid" ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  if [[ $status -ne 0 && -f "$runtime/gateway.log" ]]; then
    cat "$runtime/gateway.log" >&2 || true
  fi
  rm -rf "$runtime" || true
  exit "$status"
}
trap cleanup EXIT

cd "$runtime"
SEPIA_DATA_DIR="$runtime/data" \
SEPIA_LISTEN="127.0.0.1:$port" \
SEPIA_MASTER_KEY=MDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDA= \
SEPIA_BOOTSTRAP_TOKEN=release-smoke \
  "$package/bin/$executable" >"$runtime/gateway.log" 2>&1 &
pid=$!

check_gateway() {
  if ! kill -0 "$pid" 2>/dev/null; then
    local exit_code=0
    wait "$pid" || exit_code=$?
    pid=
    echo "packaged gateway exited early (exit code $exit_code)" >&2
    exit 1
  fi
}

for _ in {1..60}; do
  status=$(curl -fsS "http://127.0.0.1:$port/api/v1/auth/status" 2>/dev/null) || status=
  check_gateway
  if [[ "$status" == *'"initialized":false'* ]]; then
    break
  fi
  sleep 1
done
if [[ "${status:-}" != *'"initialized":false'* ]]; then
  echo "packaged gateway did not report an uninitialized status" >&2
  exit 1
fi
check_gateway
curl -fsS "http://127.0.0.1:$port/" >"$runtime/index.html"
grep -Fq '<div id="root"></div>' "$runtime/index.html"
check_gateway
