#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "usage: $0 package_directory port" >&2
  exit 2
fi

unset CDPATH
package=$(cd -- "$1" && pwd -P)
port=$2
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

# Give the gateway and each probe their own process group, including any helpers.
set -m
pid=
probe_pid=
registering=0
pending_exit=

# A signal may arrive between starting a job and saving $!. Keep the first
# exit request until cleanup can see the new PID.
request_exit() {
  pending_exit=${pending_exit:-$1}
  if (( ! registering )); then
    exit "$pending_exit"
  fi
}

finish_registration() {
  registering=0
  if [[ -n "$pending_exit" ]]; then
    exit "$pending_exit"
  fi
}

# Bash defers traps during foreground commands. A wait on a background job
# is interruptible even when only the shell receives INT or TERM.
run_probe() {
  local result=0
  registering=1
  "$@" &
  probe_pid=$!
  finish_registration
  wait "$probe_pid" || result=$?
  # The leader has been reaped. Only its process group can still need cleanup.
  terminate "-$probe_pid"
  probe_pid=
  return "$result"
}

terminate() {
  local target=$1
  if kill -TERM -- "$target" 2>/dev/null; then
    for _ in {1..10}; do
      kill -0 -- "$target" 2>/dev/null || break
      sleep 0.05
    done
    kill -KILL -- "$target" 2>/dev/null || true
  fi
}

stop_job() {
  local child=$1 target="-$1"
  kill -0 -- "$target" 2>/dev/null || target=$child
  terminate "$target"
  wait "$child" 2>/dev/null || true
}

cleanup() {
  local result=$?
  trap '' INT TERM
  if [[ -n "$probe_pid" ]]; then
    stop_job "$probe_pid"
  fi
  if [[ -n "$pid" ]]; then
    stop_job "$pid"
  fi
  if [[ $result -ne 0 && -f "$runtime/gateway.log" ]]; then
    cat "$runtime/gateway.log" >&2 || true
  fi
  rm -rf -- "$runtime"
  exit "$result"
}

runtime=$(mktemp -d)
trap cleanup EXIT
trap 'request_exit 130' INT
trap 'request_exit 143' TERM
runtime=$(cd -- "$runtime" && pwd -P)
cd "$runtime"
registering=1
SEPIA_DATA_DIR="$runtime/data" \
SEPIA_LISTEN="127.0.0.1:$port" \
SEPIA_MASTER_KEY=MDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDA= \
SEPIA_BOOTSTRAP_TOKEN=release-smoke \
  "$package/bin/$executable" >"$runtime/gateway.log" 2>&1 &
pid=$!
finish_registration

for _ in {1..60}; do
  if run_probe curl -fsS "http://127.0.0.1:$port/api/v1/auth/status" >"$runtime/status.json" 2>/dev/null; then
    status=$(<"$runtime/status.json")
    if [[ "$status" == *'"initialized":false'* ]]; then
      break
    fi
  fi
  if ! kill -0 "$pid" 2>/dev/null; then
    echo "packaged gateway exited before becoming ready" >&2
    exit 1
  fi
  run_probe sleep 1
done
if [[ "${status:-}" != *'"initialized":false'* ]]; then
  echo "packaged gateway did not report an uninitialized status" >&2
  exit 1
fi
run_probe curl -fsS "http://127.0.0.1:$port/" >"$runtime/index.html"
grep -F '<div id="root"></div>' "$runtime/index.html" >/dev/null
