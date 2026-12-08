#!/usr/bin/env bash
# Model-checks ArtifactVersions.tla with TLC and exits non-zero when any invariant breaks.
# Usage: skills/verify-artifact-versions-formal/check.sh [extra TLC options]
# Needs mise. It installs the pinned Java and TLA+ tools (checksum-verified) on first use.
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
java_tool=java@temurin-25
tlc_tool='http:tla2tools[url=https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar,checksum=sha256:936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88]@1.7.4'

command -v mise >/dev/null || { echo "FAIL: mise not found. Install it: https://mise.jdx.dev" >&2; exit 2; }
mise install --quiet "$java_tool" "$tlc_tool" >&2
jar=$(mise where "$tlc_tool")/tla2tools.jar

out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
cp "$here/ArtifactVersions.tla" "$here/ArtifactVersions.cfg" "$out/"
cd "$out"
set +e
mise exec "$java_tool" -- java -XX:+UseParallelGC -cp "$jar" tlc2.TLC -workers auto -cleanup -config ArtifactVersions.cfg "$@" ArtifactVersions.tla
status=$?
set -e
if [ $status -eq 0 ]; then echo "RESULT: PASS"; else echo "RESULT: FAIL (TLC exit $status)"; fi
exit $status
