#!/usr/bin/env bash
# Print participant commands for this Local commit, or just the pins for CI.
set -euo pipefail

if [[ ! "${1:-}" =~ ^[0-9]+\.[0-9]+-[0-9]+-CI$ || $# -gt 2 || ( $# -eq 2 && "$2" != --env ) ]]; then
  echo "Usage: $0 <exact RC chart tag, e.g. 2.2-164-CI> [--env]" >&2
  exit 1
fi

chart=$(helm show values oci://quay.io/rhdh/chart --version "$1")

# Both digests must come from the same chart. Ignore mutable tags, even when
# the chart also supplies one. Only emit values safe for .env and shell use.
image_ref() {
  local registry repository digest
  registry=$(yq -er ".$1.registry" <<< "$chart")
  repository=$(yq -er ".$1.repository" <<< "$chart")
  digest=$(yq -er ".$1.digest" <<< "$chart")
  if [[ ! "$registry" =~ ^[a-z0-9.-]+(:[0-9]+)?$ ||
        ! "$repository" =~ ^[a-z0-9._-]+(/[a-z0-9._-]+)*$ ||
        ! "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    echo "Expected a registry, repository and sha256 digest at .$1" >&2
    exit 1
  fi
  printf '%s/%s@%s' "$registry" "$repository" "$digest"
}

hub=$(image_ref image)
catalog=$(image_ref catalogIndex.image)
pins="RHDH_IMAGE=$hub
CATALOG_INDEX_IMAGE=$catalog
SEGMENT_TEST_MODE=true"
if [[ "${2:-}" == --env ]]; then
  echo "$pins"
  exit
fi

tool=${TOOL:-podman}
[[ "$tool" == podman || "$tool" == docker ]] || { echo "Use TOOL=podman or TOOL=docker" >&2; exit 1; }
commit=$(git -C "$(dirname "$0")/.." rev-parse --verify 'HEAD^{commit}')

# Keep shell options, variables and failures local to the pasted block.
cat <<EOF
# RHDH Local Test Day: chart $1
(
set -euo pipefail
test ! -e rhdh-test-day || { echo "rhdh-test-day already exists. Choose a new directory." >&2; exit 1; }
git clone https://github.com/redhat-developer/rhdh-local.git rhdh-test-day
cd rhdh-test-day
git checkout --detach $commit
unset RHDH_IMAGE CATALOG_INDEX_IMAGE LIGHTSPEED_CORE_IMAGE LIGHTSPEED_STACK_CONFIG CATALOG_ENTITIES_EXTRACT_DIR COMPOSE_FILE COMPOSE_ENV_FILES
set -C
cat > .env <<'RHDH_TEST_DAY_ENV'
$pins
RHDH_TEST_DAY_ENV
make start OVERLAYS=demo TOOL=$tool
)
EOF
