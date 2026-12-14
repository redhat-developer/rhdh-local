#!/bin/bash
# Run against a started demo. The loaded-plugins check alone cannot tell
# whether Guest can see the entity or the provider calculated any metrics.
set -euo pipefail

url="${RHDH_URL:-http://localhost:7007}"
entity=component/default/rhdh-local-demo
token=$(curl -fsS --max-time 15 "$url/api/auth/guest/refresh" | jq -er '.backstageIdentity.token')

get() {
    local path=$1
    curl -fsS --max-time 15 -H "Authorization: Bearer $token" "$url/api/$path"
}

# Catalog ingestion and Scorecard's first scheduled collection are asynchronous.
for attempt in {1..36}; do
    if get "catalog/entities/by-name/$entity" | jq -e '.metadata.name == "rhdh-local-demo"' >/dev/null &&
        get "extensions/packages?limit=1" | jq -e '.items | length > 0' >/dev/null &&
        get "scorecard/metrics/catalog/$entity" | jq -e '
            map(select(.status == "success") | {key: .id, value: (.result.value | tostring)}) | from_entries |
            (.["filecheck.readme"] | IN("true", "1")) and (.["filecheck.license"] | IN("true", "1")) and
            (.["filecheck.codeowners"] | IN("false", "0"))
        ' >/dev/null; then
        echo "Guest can read the demo component, Extensions catalog and all three Filecheck results."
        exit 0
    fi
    echo "Waiting for demo catalog ingestion and Filecheck ($attempt/36)..."
    sleep 5
done

echo "ERROR: Expected README.md and LICENSE to exist and .github/CODEOWNERS to be missing." >&2
get "scorecard/metrics/catalog/$entity" | jq '[.[] | {id, status, value: .result.value}]' >&2
exit 1
