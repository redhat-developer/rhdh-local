#!/usr/bin/env bash
# Usage: TOOL=podman ./scripts/verify-plugin-pins.sh IMAGE [plugin-config.yaml ...]
set -euo pipefail

image=${1:?Specify a locally available RHDH image}
shift
if [[ $# -eq 0 ]]; then
    set -- configs/dynamic-plugins/dynamic-plugins.yaml
fi

# Product builds expose the version directly. Community builds identify the
# source revision instead; never compare against a moving branch.
config=$("${TOOL:-podman}" image inspect "$image" | jq -e '.[0].Config')
version=$(jq -r '(.Env // [])[] | select(startswith("BACKSTAGE_VERSION=")) | split("=")[1]' <<< "$config")
if [[ -z "$version" ]]; then
    revision=$(jq -r '.Labels["org.opencontainers.image.revision"] // empty' <<< "$config")
    if [[ ! "$revision" =~ ^[0-9a-f]{40}$ ]]; then
        echo "No Backstage version or valid source revision in $image" >&2
        exit 1
    fi
    version=$(curl -fsS --max-time 30 --retry 2 "https://raw.githubusercontent.com/redhat-developer/rhdh/$revision/backstage.json" | jq -er .version)
fi
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Invalid Backstage version: $version" >&2; exit 1; }

echo "Checking plugin pins against Backstage $version ($image)"
for file in "$@"; do
    packages=$(yq -er '.plugins[].package' "$file")
    while IFS= read -r package; do
        if [[ "$package" =~ :bs_([^_]+)__ && "${BASH_REMATCH[1]}" != "$version" ]]; then
            echo "$file: $package does not match Backstage $version" >&2
            exit 1
        fi
    done <<< "$packages"
done
