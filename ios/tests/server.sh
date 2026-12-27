#!/bin/sh
# Checks how the app talks to a person's own server (BabyTracker/ServerAPI.swift) against
# the real add-on, started here on 127.0.0.1. Run on a Mac: sh ios/tests/server.sh
set -e
cd "$(dirname "$0")/.."
out="$(mktemp -d)"
xcrun swiftc -parse-as-library -o "$out/test" Shared/ServerConfig.swift BabyTracker/ServerAPI.swift tests/server.swift
DATA_DIR="$out" PORT=18071 DIRECT_PORT=18471 python3 ../baby_tracker/tests/serve_direct.py > "$out/log.txt" 2>&1 &
server=$!
trap 'kill $server 2>/dev/null' EXIT
for _ in $(seq 50); do grep -q listening "$out/log.txt" && break; sleep 0.2; done
"$out/test" "$(grep '^babytracker:' "$out/log.txt")"
