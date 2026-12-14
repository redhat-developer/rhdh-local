#!/usr/bin/env bash
# Exercise the participant block offline, including its failure paths.
set -euo pipefail

prepare="$PWD/scripts/prepare-test-day.sh"
COMMIT=$(git rev-parse HEAD)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
export PATH="$tmp:$PATH"
cat > helm <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ "$*" == "show values oci://quay.io/rhdh/chart --version 2.2-164-CI" ]]
cat "${VALUES:-values.yaml}"
EOF
chmod +x helm

hub="sha256:$(printf '%064d' 1)"
catalog="sha256:$(printf '%064d' 2)"
cat > values.yaml <<EOF
image: {registry: quay.io, repository: rhdh/hub, digest: $hub}
catalogIndex:
  image: {registry: quay.io, repository: rhdh/catalog, digest: $catalog}
EOF
cat > expected <<EOF
RHDH_IMAGE=quay.io/rhdh/hub@$hub
CATALOG_INDEX_IMAGE=quay.io/rhdh/catalog@$catalog
SEGMENT_TEST_MODE=true
EOF
"$prepare" 2.2-164-CI --env | diff -u expected -
TOOL=docker "$prepare" 2.2-164-CI > start.sh

# Stub the participant's git and make, but run the actual paste in Bash.
cat > git <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
case "$1" in
  clone) mkdir "$3" ;;
  checkout) [[ "$*" == "checkout --detach $COMMIT" ]] ;;
  *) exit 1 ;;
esac
EOF
cat > ./make <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ "$*" == "start OVERLAYS=demo TOOL=docker" && -z "${RHDH_IMAGE:-}" ]]
diff -u ../expected .env
touch started
EOF
chmod +x git make
export COMMIT
RHDH_IMAGE=stale bash start.sh
[[ -f rhdh-test-day/started ]]
echo "user settings" > rhdh-test-day/.env
if bash start.sh; then exit 1; fi
grep -qx 'user settings' rhdh-test-day/.env

if "$prepare" 2.2 --env; then exit 1; fi
for digest in "$hub" "$catalog"; do
  for bad in missing 'sha256:abc' "\$(bad)"; do
    sed "s/$digest/$bad/" values.yaml > invalid
    if VALUES=invalid "$prepare" 2.2-164-CI --env > output; then exit 1; fi
    [[ ! -s output ]]
  done
done
echo "Test Day instructions passed"
