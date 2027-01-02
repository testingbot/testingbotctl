#!/bin/bash
# Regenerates src/utils/maestro_flow_schema.json, the commands and arguments a
# flow may use, from a Maestro release. Maestro derives it from its own parser
# (FlowCommandSchema, 2.13 and newer), so nothing in it is written by hand.
# Needs Java 17 or newer.
#
# Usage: scripts/update-maestro-schema.sh 2.14.0
set -euo pipefail

version="${1:?usage: $0 <maestro version>}"
target="$(cd "$(dirname "$0")/.." && pwd)/src/utils/maestro_flow_schema.json"
work="$(mktemp -d)"
trap 'rm -rf "${work:?}"' EXIT

curl -fsSL -o "$work/maestro.zip" \
  "https://github.com/mobile-dev-inc/maestro/releases/download/cli-$version/maestro.zip"
unzip -q "$work/maestro.zip" -d "$work"
cat > "$work/Schema.java" <<'JAVA'
public class Schema {
  public static void main(String[] args) {
    System.out.println(
        maestro.orchestra.yaml.schema.FlowCommandSchema.INSTANCE.asJson());
  }
}
JAVA
java -cp "$work/maestro/lib/*" "$work/Schema.java" > "$work/schema.json"
mv "$work/schema.json" "$target"
echo "Updated $target. Set MAESTRO_VERSION in src/utils/flow_check.ts to $version."
