#!/bin/sh
# Checks the on-phone data routes and the iCloud record handling on a Mac.
# Nothing is sent to iCloud. Run from anywhere: sh ios/tests/run.sh
set -e
cd "$(dirname "$0")/.."
out="$(mktemp -d)"
xcrun swiftc -o "$out/test" Shared/AppMode.swift BabyTracker/Local/LocalStore.swift \
    BabyTracker/Local/LocalAPI.swift BabyTracker/Local/SyncSchema.swift BabyTracker/Local/SyncStore.swift \
    BabyTracker/Local/ImportStore.swift BabyTracker/Local/Backup.swift \
    Shared/ServerConfig.swift Shared/Snapshot.swift Shared/QuickLog.swift BabyTracker/Local/ServerMirror.swift BabyTracker/Reminders.swift tests/siri.swift tests/main.swift
NAPLET_DB="$out/test.sqlite" "$out/test"
