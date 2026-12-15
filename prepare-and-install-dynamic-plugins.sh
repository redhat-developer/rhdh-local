#!/bin/bash

set -euo pipefail

# Workaround for various issues

# Fix for https://issues.redhat.com/browse/RHIDP-3939
# needed for < 1.4
# if there is no config than the files in dynamic-plugins-root are from the image, and we need to remove them

# Entrypoint for the install-dynamic-plugins container.
# Prepares the dynamic-plugins config, applies compatibility fixes,
# and runs install-dynamic-plugins.sh to generate app-config.dynamic-plugins.yaml.

if [ -d "dynamic-plugins-root" ]; then
    echo "dynamic-plugins-root exists"
    if [ ! -f "dynamic-plugins-root/app-config.dynamic-plugins.yaml" ]; then
        echo "app-config.dynamic-plugins.yaml does not exist"
        echo "Clearing dynamic-plugins-root contents to fix RHIDP-3939"
        rm -rf ./dynamic-plugins-root/* ./dynamic-plugins-root/.* 2>/dev/null || true
    fi
fi

# Fix for https://issues.redhat.com/browse/RHIDP-4410
# needed for < 1.3.0
echo "Removing ~/.npmrc to fix RHIDP-4410"
rm -rf ~/.npmrc

# handle dynamic-plugins config override
DYNAMIC_PLUGINS_DEFAULT="/opt/app-root/src/configs/dynamic-plugins/dynamic-plugins.yaml"
DYNAMIC_PLUGINS_OVERRIDE="/opt/app-root/src/configs/dynamic-plugins/dynamic-plugins.override.yaml"
LINK_TARGET="/opt/app-root/src/dynamic-plugins.yaml"
NPMRC_PATH="/opt/app-root/src/configs/.npmrc"

# The installer resolves ref:// only in the main list, so the demo renders one
# list instead of using includes. User overrides are ignored for repeatability.
DEMO_DYNAMIC_PLUGINS="/opt/app-root/src/dynamic-plugins-root/demo-dynamic-plugins.yaml"
DEMO_RENDERER="/opt/app-root/src/prepare-demo.mts"

if [[ "${RHDH_DEMO:-}" == "true" ]]; then
    if [[ -f "$DYNAMIC_PLUGINS_OVERRIDE" ]]; then
        echo "[warn] Demo mode ignores $DYNAMIC_PLUGINS_OVERRIDE"
    fi
    if [[ ! -f "$DEMO_RENDERER" ]]; then
        echo "[error] $DEMO_RENDERER is missing; start the demo through the compose-demo.yaml overlay" >&2
        exit 1
    fi
    echo "Demo mode: rendering the demo dynamic plugins configuration"
    node "$DEMO_RENDERER"
    ln -sf "$DEMO_DYNAMIC_PLUGINS" "$LINK_TARGET"
elif [[ -f "$DYNAMIC_PLUGINS_OVERRIDE" ]]; then
    echo "Using dynamic-plugins.override.yaml"
    ln -sf "$DYNAMIC_PLUGINS_OVERRIDE" "$LINK_TARGET"
elif [ -f "/opt/app-root/src/configs/dynamic-plugins.yaml" ]; then
    echo "[warn] Using legacy dynamic-plugins.yaml. This method is deprecated. You can override the dynamic plugins configuration by renaming your file into configs/dynamic-plugins/dynamic-plugins.override.yaml"
    ln -sf "/opt/app-root/src/configs/dynamic-plugins.yaml" "$LINK_TARGET"
else
    echo "Using default dynamic-plugins.yaml"
    ln -sf "$DYNAMIC_PLUGINS_DEFAULT" "$LINK_TARGET"
fi

# If a .npmrc was mounted, set the NPM_CONFIG_USERCONFIG env var
if [ -f "$NPMRC_PATH" ]; then
    echo "Found .npmrc, setting NPM_CONFIG_USERCONFIG"
    export NPM_CONFIG_USERCONFIG="$NPMRC_PATH"
else
    echo "No .npmrc found, skipping NPM_CONFIG_USERCONFIG"
fi

DYNAMIC_PLUGINS_ROOT="/opt/app-root/src/dynamic-plugins-root"
DYNAMIC_PLUGINS_EXTENSIONS_FILE="$DYNAMIC_PLUGINS_ROOT/dynamic-plugins.extensions.yaml"
if [ ! -f "$DYNAMIC_PLUGINS_EXTENSIONS_FILE" ]; then
    echo "$DYNAMIC_PLUGINS_EXTENSIONS_FILE does not exist - creating it to enable dynamic plugins installation by using Extensions..."
    cat <<EOF > "$DYNAMIC_PLUGINS_EXTENSIONS_FILE"
includes:
  - dynamic-plugins.default.yaml

plugins: []
EOF
    chown 1001 "$DYNAMIC_PLUGINS_EXTENSIONS_FILE"
    echo '... file '$DYNAMIC_PLUGINS_EXTENSIONS_FILE' created!'
fi

echo "Running install-dynamic-plugins.sh"
./install-dynamic-plugins.sh "$DYNAMIC_PLUGINS_ROOT"
