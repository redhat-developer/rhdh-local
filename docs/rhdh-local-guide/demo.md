The demo overlay starts RHDH Local with sample content for demos and Test Days. It uses the regular RHDH Local defaults, then adds:

- A sample `rhdh-local-demo` component in the catalog.
- Scorecard with the Filecheck provider. It checks the component's repository for `README.md`, `LICENSE` and `.github/CODEOWNERS`.
- Disabled Segment telemetry.

Sign in as Guest. The demo ignores `dynamic-plugins.override.yaml`, `components.override.yaml` and `users.override.yaml`, so everyone gets the same plugins and catalog. Your `app-config.local.yaml` still applies, for example for tokens or proxy settings. Use it on one machine for one person. For installation, Keycloak, multi-user RBAC, Kubernetes or Topology tests, use a cluster instance from [RHDH Test Instance](https://github.com/redhat-developer/rhdh-test-instance) instead.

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

The demo uses its own Compose project, `rhdh-local-demo`, so its plugin volumes stay separate from your regular instance. Both use the same container names and port, so stop one before you start the other:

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
