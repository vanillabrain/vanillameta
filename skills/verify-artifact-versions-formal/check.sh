#!/usr/bin/env bash
# Model-checks ArtifactVersions.tla with TLC and exits non-zero when any invariant breaks.
# Usage: skills/verify-artifact-versions-formal/check.sh [extra TLC options]
# Needs Java 11+ (JAVA or the first `java` that runs) and TLA+ tools v1.7.4, cached outside the repo.
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
cache=${XDG_CACHE_HOME:-$HOME/.cache}/vanillameta-formal
jar=$cache/tla2tools-1.7.4.jar
sha=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88

if [ ! -f "$jar" ]; then
  mkdir -p "$cache"
  echo "fetching TLA+ tools v1.7.4 into $cache" >&2
  curl -fsSL -o "$jar.part" https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar
  mv "$jar.part" "$jar"
fi
actual=$(shasum -a 256 "$jar" | cut -d' ' -f1)
[ "$actual" = "$sha" ] || { echo "FAIL: $jar has sha256 $actual, expected $sha" >&2; exit 2; }

java=${JAVA:-}
for candidate in "$java" /opt/homebrew/opt/openjdk/bin/java java; do
  [ -n "$candidate" ] && "$candidate" -version >/dev/null 2>&1 && { java=$candidate; break; }
done
"$java" -version >/dev/null 2>&1 || { echo "FAIL: no working Java. Set JAVA=/path/to/java" >&2; exit 2; }

out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
cp "$here/ArtifactVersions.tla" "$here/ArtifactVersions.cfg" "$out/"
cd "$out"
set +e
"$java" -XX:+UseParallelGC -cp "$jar" tlc2.TLC -workers auto -cleanup -config ArtifactVersions.cfg "$@" ArtifactVersions.tla
status=$?
set -e
if [ $status -eq 0 ]; then echo "RESULT: PASS"; else echo "RESULT: FAIL (TLC exit $status)"; fi
exit $status
