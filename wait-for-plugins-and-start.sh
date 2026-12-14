#!/bin/bash

set -euo pipefail

# This script is a workaround for podman-compose absence of support for depends_on

# Entrypoint for the main RHDH container.
# Waits for the dynamic plugin config to be generated,
# then starts the Backstage backend with appropriate config files.
#
# If user-supplied override files for catalog entities (users/components) exist,
# this script replaces their paths in the base config accordingly.

DYNAMIC_PLUGINS_CONFIG="dynamic-plugins-root/app-config.dynamic-plugins.yaml"
DYNAMIC_PLUGINS_LOCK="dynamic-plugins-root/install-dynamic-plugins.lock"
DEFAULT_APP_CONFIG="configs/app-config/app-config.yaml"
PATCHED_APP_CONFIG="generated/app-config.patched.yaml"
DB_APP_CONFIG="configs/app-config/app-config.db.yaml"

USER_APP_CONFIG="configs/app-config/app-config.local.yaml"
LEGACY_USER_APP_CONFIG="configs/app-config.local.yaml"

USERS_OVERRIDE="configs/catalog-entities/users.override.yaml"

COMPONENTS_LOCATION="/opt/app-root/src/configs/catalog-entities/components.override.yaml"
DEMO_COMPONENTS="configs/demo/components.yaml"

mkdir -p generated

# Copy TechDocs source files into a writable workdir for in-place mkdocs.yaml updates
# during TechDocs generation
TECHDOCS_SOURCE="/opt/app-root/src/techdocs-source"
TECHDOCS_WORKDIR="/opt/app-root/src/techdocs-workdir"
if [[ -d "$TECHDOCS_SOURCE" ]]; then
  echo "Syncing TechDocs source files to writable workdir"
  mkdir -p "$TECHDOCS_WORKDIR"
  cp -a "$TECHDOCS_SOURCE/"* "$TECHDOCS_WORKDIR/"
fi

cp -f "$DEFAULT_APP_CONFIG" "$PATCHED_APP_CONFIG"

# Wait until the dynamic plugin installer has finished.
# The installer creates a lock file while it is extracting plugins and generating
# the config. We must wait for BOTH conditions:
#   1. The config YAML exists (installer has started writing output)
#   2. The lock file is gone (installer has finished extracting ALL plugins)
# Without the lock check, RHDH can start before auth provider plugins (like the
# guest provider) are fully extracted, causing "No authentication providers" errors.
while [[ ! -f "$DYNAMIC_PLUGINS_CONFIG" ]] || [[ -f "$DYNAMIC_PLUGINS_LOCK" ]]; do
  echo "Waiting for dynamic plugins installation to complete ..."
  sleep 2
done

# Apply overrides by replacing target paths in the patched config
if [[ -f "$USERS_OVERRIDE" && "${RHDH_DEMO:-}" == "true" ]]; then
  echo "[warn] Demo mode ignores $USERS_OVERRIDE"
elif [[ -f "$USERS_OVERRIDE" ]]; then
  echo "Applying users override"
  sed -i "s|/opt/app-root/src/configs/catalog-entities/users.yaml|/opt/app-root/src/$USERS_OVERRIDE|" "$PATCHED_APP_CONFIG"
fi

# The demo always uses its sample component, even when components.override.yaml exists.
if [[ "${RHDH_DEMO:-}" == "true" ]]; then
  if [[ -f "$DEMO_COMPONENTS" ]]; then
    echo "Applying demo catalog components: $DEMO_COMPONENTS"
    sed -i "s|$COMPONENTS_LOCATION|/opt/app-root/src/$DEMO_COMPONENTS|" "$PATCHED_APP_CONFIG"
    if ! grep -q "/opt/app-root/src/$DEMO_COMPONENTS" "$PATCHED_APP_CONFIG"; then
      echo "[warn] $COMPONENTS_LOCATION is not in $PATCHED_APP_CONFIG; the demo component will not load"
    fi
  else
    echo "[warn] RHDH_DEMO is set but $DEMO_COMPONENTS is missing; using the default components location"
  fi
fi

# Auto-wire Postgres when compose-with-db sets WITH_POSTGRES=true.
# Loaded after the patched default config (SQLite) and before user local config.
EXTRA_CONFIGS=""
if [[ "${WITH_POSTGRES:-}" == "true" ]]; then
  echo "Using Postgres config: $DB_APP_CONFIG"
  EXTRA_CONFIGS="$DB_APP_CONFIG"
fi

# Add local config if available (always last so users can override)
if [[ -f "$USER_APP_CONFIG" ]]; then
  echo "Using user config: $USER_APP_CONFIG"
  EXTRA_CONFIGS="$EXTRA_CONFIGS $USER_APP_CONFIG"
elif [[ -f "$LEGACY_USER_APP_CONFIG" ]]; then
  echo "[warn] Using legacy app-config.local.yaml. This is deprecated. Please migrate to $USER_APP_CONFIG."
  EXTRA_CONFIGS="$EXTRA_CONFIGS $LEGACY_USER_APP_CONFIG"
fi

EXTRA_CLI_ARGS=""
for config in $EXTRA_CONFIGS; do
  EXTRA_CLI_ARGS="$EXTRA_CLI_ARGS --config $config"
done

# Start Backstage backend
# Allows variable expansion for CLI args
# shellcheck disable=SC2086 
exec node packages/backend --no-node-snapshot \
  --config "app-config.yaml" \
  --config app-config.example.yaml \
  --config app-config.example.production.yaml \
  --config "$DYNAMIC_PLUGINS_CONFIG" \
  --config "$PATCHED_APP_CONFIG" $EXTRA_CLI_ARGS
