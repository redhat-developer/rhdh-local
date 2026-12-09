## Using a PostgreSQL database

By default, in-memory db is used.
If you want to use PostgreSQL with RHDH, here are the steps:

> **NOTE**: You must have [Red Hat Login](https://access.redhat.com/RegistryAuthentication#getting-a-red-hat-login-2) to use the PostgreSQL image from `registry.redhat.io` (for example [rhel10/postgresql-18](https://catalog.redhat.com/en/software/containers/rhel10/postgresql-18/6942a60aab9edd836017e3d0)).

The examples below use `podman` and `podman compose`. If you use Docker, replace `podman` with `docker` (for example `docker login`, `docker compose`, `docker exec`).

`default.env` already supplies the `POSTGRES_*` defaults via `env_file`. Put only the values you want to change in your project `.env` (or export them). You do not need to copy every `POSTGRES_*` key. You can pin the Postgres image with `POSTGRES_IMAGE` in `.env` (see [`compose-with-db.yaml`](https://github.com/redhat-developer/rhdh-local/blob/main/compose-with-db.yaml)).

> **Warning:** If you already run optional Postgres and have a persisted `/var/lib/pgsql/data` volume from an **older major** image, do **not** only bump `POSTGRES_IMAGE` (or the default image major). Follow [Upgrading PostgreSQL](#upgrading-postgresql) first so the volume is upgraded safely.

1. Login to container registry with *Red Hat Login* credentials to use `postgresql` image

   ```sh
   podman login registry.redhat.io
   ```

2. If you have data from an earlier version of RHDH Local, follow [Reuse an existing PostgreSQL volume](#reuse-an-existing-postgresql-volume) before starting the updated overlay.

3. Start RHDH with the optional Postgres overlay [`compose-with-db.yaml`](https://github.com/redhat-developer/rhdh-local/blob/main/compose-with-db.yaml). Note that the order of the YAML files is important:

   ```sh
   podman compose -f compose.yaml -f compose-with-db.yaml up -d
   ```

   You can combine this with other overlays the same way. For example, with the [corporate proxy](corporate-proxy-setup-sim.md) setup:

   ```sh
   podman compose -f compose.yaml -f compose-with-db.yaml -f compose-with-corporate-proxy.yaml up -d
   ```

   The overlay sets `WITH_POSTGRES=true` on the `rhdh` service. On startup, RHDH loads the Postgres `backend.database` config from [`app-config.db.yaml`](https://github.com/redhat-developer/rhdh-local/blob/main/configs/app-config/app-config.db.yaml) after the default SQLite settings. You do not need to edit [`app-config.local.yaml`](https://github.com/redhat-developer/rhdh-local/blob/main/configs/app-config/app-config.local.example.yaml) for basic Postgres use.

The overlay uses a project-scoped named volume. Use the same Compose project name and overlay files on each invocation so a normal `down` followed by `up` reuses the database. For a fresh installation, `down --volumes` deletes the managed database volume.

### Reuse an existing PostgreSQL volume

Earlier overlays created an anonymous database volume. Before replacing the old `db` container, stop RHDH and any other database writers, back up PostgreSQL, and record the volume attached to its data directory. Keep the same PostgreSQL image version while switching the mount.

```sh
podman inspect db --format '{{range .Mounts}}{{if eq .Destination "/var/lib/pgsql/data"}}{{.Name}}{{end}}{{end}}'
```

If this prints an empty name or the old container is already gone, locate and verify the original volume or restore a verified database backup before proceeding.

Add the following to your local `compose.postgres-volume.local.yaml`, replacing the example name with the exact volume name from inspection. Marking the volume external makes Compose require that it already exists and keeps it outside the project's volume cleanup.

```yaml
volumes:
  postgres-data:
    external: true
    name: REPLACE_WITH_EXISTING_VOLUME_NAME
```

Start the updated stack with all three files. Include this override on subsequent Compose commands, including the PostgreSQL upgrade steps below. Keep any other overlays you already use.

```sh
podman compose -f compose.yaml -f compose-with-db.yaml -f compose.postgres-volume.local.yaml up -d
```

Inspect the recreated container to confirm it uses the original volume. Verify a known catalog entry or database row before resuming writes.

### Optional database overrides

Put database overrides in [`app-config.local.yaml`](https://github.com/redhat-developer/rhdh-local/blob/main/configs/app-config/app-config.local.example.yaml). That file is loaded last, so it wins over [`app-config.db.yaml`](https://github.com/redhat-developer/rhdh-local/blob/main/configs/app-config/app-config.db.yaml). For example, an explicit SQLite block would switch you back to in-memory storage even with the overlay.

If you need `pluginDivisionMode: schema` (one database, one schema per plugin — useful when the DB user cannot create multiple databases), add this to `app-config.local.yaml`. Deep merge keeps `client` and `connection` from [`app-config.db.yaml`](https://github.com/redhat-developer/rhdh-local/blob/main/configs/app-config/app-config.db.yaml):

```yaml
backend:
  database:
    pluginDivisionMode: schema
```

## Upgrading PostgreSQL

To move the optional Postgres service to a newer major version of the [sclorg PostgreSQL container](https://github.com/sclorg/postgresql-container), use the image’s built-in upgrade by setting `POSTGRESQL_UPGRADE=copy` for a single boot. That runs `pg_upgrade` inside the container and keeps the existing data volume; do not delete the Postgres data directory for this path.

The new image must support upgrading from your current major version (its `POSTGRESQL_PREV_VERSION` must match). See [Upgrading Database](https://github.com/sclorg/postgresql-container/blob/master/src/root/usr/share/container-scripts/postgresql/README.md) for `POSTGRESQL_UPGRADE=copy` vs `hardlink` (prefer `copy`).

> **Warning:** Back up the Postgres data volume (or take a host-level snapshot) before upgrading. Stop RHDH first so nothing writes to the database during the upgrade. The `copy` mode needs roughly as much free space as the current data directory.

Do not edit tracked [`compose-with-db.yaml`](https://github.com/redhat-developer/rhdh-local/blob/main/compose-with-db.yaml) for the upgrade. Put temporary settings in gitignored `compose.override.yaml` instead. Pulling a newer default image major in `compose-with-db.yaml` is not a silent safe upgrade for an existing data volume — follow the steps below when the image major changes.

When using `-f compose-with-db.yaml`, Compose does not auto-load `compose.override.yaml`. Include it explicitly on upgrade commands. Keep every other `-f` overlay you already use (for example `-f compose-with-corporate-proxy.yaml`).

The `psql` examples below use `POSTGRES_USER` from the container environment (`default.env` / `.env`). `sh -c` is required so the variable expands inside the container.

### Steps

1. Note your current Postgres version and image:

   ```sh
   podman exec db sh -c 'psql -U "${POSTGRES_USER:-postgres}" -c "SHOW server_version;"'
   podman inspect db --format '{{.Config.Image}}'
   ```

2. Stop RHDH so it does not write during the upgrade:

   ```sh
   podman compose -f compose.yaml -f compose-with-db.yaml stop rhdh
   ```

3. Point at the target major image and enable a one-time upgrade boot:

   - In your project `.env`, set `POSTGRES_IMAGE` to the newer image (for example `registry.redhat.io/rhel10/postgresql-18:latest`).
   - Copy the temporary override example:

   ```sh
   cp compose.postgres-upgrade.override.example.yaml compose.override.yaml
   ```

   That override only adds `POSTGRESQL_UPGRADE=copy` for this boot.

4. Recreate and start the `db` **container** so it boots the new image against the **existing** data volume (do **not** run `podman compose down --volumes` / `docker compose down --volumes`):

   ```sh
   podman compose -f compose.yaml -f compose-with-db.yaml -f compose.override.yaml up -d db
   ```

   Wait until `db` is healthy (`podman compose -f compose.yaml -f compose-with-db.yaml -f compose.override.yaml ps`), then confirm the new major version:

   ```sh
   podman exec db sh -c 'psql -U "${POSTGRES_USER:-postgres}" -c "SHOW server_version;"'
   ```

   The first start can take a minute while `pg_upgrade` runs. Your databases and rows stay on the mounted volume under `/var/lib/pgsql/data`; only the container/image changes.

5. Refresh collation versions if PostgreSQL warns about a collation mismatch (common when the image base OS changes). Run for `postgres`, `template1`, and each user database:

   ```sh
   podman exec db sh -c 'psql -U "${POSTGRES_USER:-postgres}" -c "ALTER DATABASE postgres REFRESH COLLATION VERSION;"'
   podman exec db sh -c 'psql -U "${POSTGRES_USER:-postgres}" -c "ALTER DATABASE template1 REFRESH COLLATION VERSION;"'
   # Repeat for each application database, for example:
   # podman exec db sh -c 'psql -U "${POSTGRES_USER:-postgres}" -c "ALTER DATABASE \"<dbname>\" REFRESH COLLATION VERSION;"'
   ```

6. Remove `POSTGRESQL_UPGRADE` by deleting `compose.override.yaml` (or stripping that env from it), then force-recreate only the `db` **container** so the updated environment takes effect:

   ```sh
   rm compose.override.yaml
   podman compose -f compose.yaml -f compose-with-db.yaml up -d --force-recreate db
   ```

   Keep `POSTGRES_IMAGE` in `.env` if you want to pin the major; otherwise the default from `compose-with-db.yaml` applies.

   `--force-recreate` replaces the container; it does **not** create a fresh database or wipe `/var/lib/pgsql/data`. Compose keeps the existing volume as long as you do not pass `--volumes` / `-v` to `podman compose down` / `docker compose down` or otherwise remove that volume.

7. Start RHDH again and verify the instance:

   ```sh
   podman compose -f compose.yaml -f compose-with-db.yaml up -d rhdh
   ```

   Open [http://localhost:7007](http://localhost:7007) and confirm your catalog (or other persisted data) is still present.

### What not to do

- Do not edit `compose-with-db.yaml` for upgrades (use `.env` + temporary `compose.override.yaml`).
- Do not delete the Postgres data volume as part of this upgrade (`podman compose down --volumes` / `docker compose down --volumes`, `volume rm`, pruning volumes, etc.).
- Do not treat `--force-recreate db` as a data reset — it only recreates the container.
- Do not leave `POSTGRESQL_UPGRADE` set after the upgrade succeeds.
- Prefer `copy` over `hardlink` unless you understand the [sclorg hardlink trade-offs](https://github.com/sclorg/postgresql-container/blob/master/src/root/usr/share/container-scripts/postgresql/README.md).
- Do not wipe Lightspeed/RAG or other non-Postgres compose volumes when recycling the stack.
- Do not skip a major version unless the target image documents that hop (`POSTGRESQL_PREV_VERSION`).
