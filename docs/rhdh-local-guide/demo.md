The demo overlay starts RHDH Local with sample content for demos and Test Days. It uses the regular RHDH Local defaults, then adds:

- A sample `rhdh-local-demo` component in the catalog.
- Scorecard with the Filecheck provider. It checks the component's repository for `README.md`, `LICENSE` and `.github/CODEOWNERS`.
- Disabled Segment telemetry.

Sign in as Guest. The demo ignores `dynamic-plugins.override.yaml`, `components.override.yaml` and `users.override.yaml`, so everyone gets the same plugins and catalog. Your `app-config.local.yaml` still applies, for example for tokens or proxy settings. Use it on one machine for one person. For installation, Keycloak, multi-user RBAC, Kubernetes or Topology tests, use a cluster instance from [RHDH Test Instance](https://github.com/redhat-developer/rhdh-test-instance) instead.

The demo replaces the target of the components location in the default config with `configs/demo/components.yaml`. Backstage replaces config arrays instead of merging them, so if your `app-config.local.yaml` sets `catalog.locations`, your list wins and the demo component is missing. Add the demo location to your list, using the path inside the container:

```yaml
catalog:
  locations:
    - type: file
      target: /opt/app-root/src/configs/demo/components.yaml
```

## Start the demo

=== "Podman"
    ```bash
    make start OVERLAYS=demo
    ```

=== "Docker"
    ```bash
    make start OVERLAYS=demo TOOL=docker
    ```

Add Orchestrator with `OVERLAYS="demo orchestrator"`. Pass the same `OVERLAYS` (and `TOOL`) to every later `make` command.

Open [http://localhost:7007](http://localhost:7007), then open **rhdh-local-demo** in the catalog. Scorecard collects its first results about a minute after startup: `README.md` and `LICENSE` exist, and `.github/CODEOWNERS` is missing.

The demo uses its own Compose project, `rhdh-local-demo`, so its plugin volumes stay separate from your regular instance. `compose-demo.yaml` carries the same project name, so calling Compose directly with `-f compose.yaml -f compose-demo.yaml` also stays separate with Docker Compose v2 or a current podman-compose, and `--project-name` still overrides it.

The demo cannot be combined with the `dynamic-plugins-root` overlay. That overlay mounts your host `dynamic-plugins-root` directory into the containers, where the demo writes its own rendered plugin list.

The demo containers have their own names (`rhdh-demo`, `rhdh-plugins-installer-demo`, `lightspeed-core-demo`), so stopping them leaves your regular instance alone. Both instances still use port 7007, so bring the running instance down before you start the other, passing its own `OVERLAYS` and `TOOL`. Stop the demo the same way you started it:

=== "Podman"
    ```bash
    make down OVERLAYS=demo     # keep the demo volumes
    make clean OVERLAYS=demo    # remove the demo volumes
    ```

=== "Docker"
    ```bash
    make down OVERLAYS=demo TOOL=docker
    make clean OVERLAYS=demo TOOL=docker
    ```

With `OVERLAYS="demo orchestrator"`, both instances use the `sonataflow` container name, which the demo overlay cannot rename. With an older podman-compose, stop a regular Orchestrator instance before the demo's `down` or `clean`, or it may remove that container too.

## Test Day

Before a Test Day, the host prints the setup commands for an exact release candidate chart from a clean checkout of the tested commit. This needs Node.js 22.18 or later and a one-time `npm ci --ignore-scripts`:

=== "Podman"
    ```bash
    node scripts/prepare-test-day.ts 2.2-164-CI
    ```

=== "Docker"
    ```bash
    TOOL=docker node scripts/prepare-test-day.ts 2.2-164-CI
    ```

The commands clone RHDH Local into a new `rhdh-test-day` directory, check out the tested commit, write a `.env` with the hub and plugin catalog image digests from that chart, and start the demo. They stop instead of overwriting an existing directory or `.env`.

The host must push the commit and run the **CI** workflow with the chart tag before sharing the commands. The workflow starts the demo with both images on AMD64 and ARM64 and checks Guest sign-in, the loaded plugins, Extensions and the Filecheck results.
