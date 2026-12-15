#!/usr/bin/env node
/**
 * Reads an exact release candidate chart, or publishes the RHDH Local Test Day
 * commands for a tuple that CI already tested:
 *
 *   node scripts/prepare-test-day.ts 2.2-164-CI --env    # pins for .env or $GITHUB_OUTPUT
 *   RHDH_IMAGE=... CATALOG_INDEX_IMAGE=... COMMIT=... \
 *     node scripts/prepare-test-day.ts 2.2-164-CI --commands
 *
 * `--env` reads the chart from the registry directly, so Helm is not needed.
 * `--commands` never touches the registry or git: it only formats the images and
 * the commit that the Test Day workflow passed in, so the commands always match
 * the build that the workflow tested.
 *
 * Requires Node.js 22.18+ and `npm ci --ignore-scripts`.
 */
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import { parse } from "yaml";

const CHART = /^\d+\.\d+-\d+-CI$/u;
const REGISTRY = /^[a-z0-9.-]+(:\d+)?$/u;
const REPOSITORY = /^[a-z0-9._-]+(\/[a-z0-9._-]+)*$/u;
const DIGEST = /^sha256:[0-9a-f]{64}$/u;
const IMAGE = /^([^/@]+)\/([^/@]+(?:\/[^/@]+)*)@([^/]+)$/u;
const COMMIT = /^[0-9a-f]{40}$/u;
const VALUES = /^[^/]+\/values\.yaml$/u;
const CHART_REPOSITORY = "rhdh/chart";
const CHART_LAYER = "application/vnd.cncf.helm.chart.content.v1.tar+gzip";
/**
 * A host variable must not reach Compose: every variable that compose.yaml and
 * compose-demo.yaml interpolate, plus the Compose overrides that can switch the
 * file list, the environment files or the project name.
 */
const UNSET = [
  "CATALOG_ENTITIES_EXTRACT_DIR",
  "CATALOG_INDEX_IMAGE",
  "COMPOSE_DISABLE_ENV_FILE",
  "COMPOSE_ENV_FILES",
  "COMPOSE_FILE",
  "COMPOSE_PROFILES",
  "COMPOSE_PROJECT_NAME",
  "LIGHTSPEED_CORE_IMAGE",
  "LIGHTSPEED_STACK_CONFIG",
  "RHDH_IMAGE",
  "VERTEX_AI_CREDENTIALS_PATH",
];
/**
 * `podman volume ls` and `podman ps` talk to Podman, but a docker-compose
 * provider inherits these and follows another engine, so the Podman block clears
 * them too. The Docker block keeps them: `docker volume ls`, `docker ps` and
 * `docker compose` all honour the same endpoint.
 */
const PODMAN_UNSET = ["DOCKER_CONTEXT", "DOCKER_HOST"];

/** Both container names hold port 7007, so the Test Day cannot start while either exists. */
const INSTANCE_CONTAINERS = ["rhdh", "rhdh-demo"];

/** Reads the top-level values.yaml from a Helm chart archive (.tgz). */
export function valuesFromChartArchive(archive: Buffer): string {
  const tar = gunzipSync(archive);
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const field = (start: number, end: number) => {
      const value = header.toString("latin1", start, end);
      const nul = value.indexOf("\0");
      return (nul === -1 ? value : value.slice(0, nul)).trim();
    };
    const name = field(0, 100);
    const sizeField = field(124, 136);
    // At most 12 octal digits, so the parsed size is always a safe integer.
    if (!/^[0-7]+$/u.test(sizeField)) {
      throw new Error(`The chart archive has an unreadable size for ${name}: "${sizeField}"`);
    }
    const size = Number.parseInt(sizeField, 8);
    // Every entry is a 512-byte header and a padded body, so the loop advances.
    const start = offset + 512;
    const end = start + size;
    if (end > tar.length) {
      throw new Error(`The chart archive is truncated: ${name} needs ${size} bytes`);
    }
    if (VALUES.test(name)) {
      if (header[156] !== 0x30 && header[156] !== 0x00) {
        throw new Error(`${name} in the chart archive is not a regular file`);
      }
      return tar.toString("utf8", start, end);
    }
    offset = start + Math.ceil(size / 512) * 512;
  }
  throw new Error("The chart has no values.yaml");
}

async function fetchOk(url: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${url} returned ${response.status}`);
  return response;
}

/** Same values as `helm show values oci://quay.io/rhdh/chart --version <chart>`. */
export async function chartValues(chart: string): Promise<string> {
  const registry = `https://quay.io/v2/${CHART_REPOSITORY}`;
  const auth = `https://quay.io/v2/auth?service=quay.io&scope=repository:${CHART_REPOSITORY}:pull`;
  const { token } = (await (await fetchOk(auth)).json()) as { token?: string };
  const headers = { Authorization: `Bearer ${token}` };
  const manifest = (await (
    await fetchOk(`${registry}/manifests/${chart}`, {
      headers: { ...headers, Accept: "application/vnd.oci.image.manifest.v1+json" },
    })
  ).json()) as { layers?: { mediaType?: string; digest?: string }[] };
  const digest = manifest.layers?.find((layer) => layer.mediaType === CHART_LAYER)?.digest;
  if (!digest || !DIGEST.test(digest))
    throw new Error(`No Helm chart in ${CHART_REPOSITORY}:${chart}`);
  const archive = Buffer.from(
    await (await fetchOk(`${registry}/blobs/${digest}`, { headers })).arrayBuffer(),
  );
  if (`sha256:${createHash("sha256").update(archive).digest("hex")}` !== digest) {
    throw new Error("The chart archive does not match its digest");
  }
  return valuesFromChartArchive(archive);
}

/** Accepts only the `registry/repository@sha256:<64 hex>` form that .env needs. */
function imageReference(reference: string): string {
  const match = IMAGE.exec(reference);
  if (
    !REGISTRY.test(match?.[1] ?? "") ||
    !REPOSITORY.test(match?.[2] ?? "") ||
    !DIGEST.test(match?.[3] ?? "")
  ) {
    throw new Error(`Expected registry/repository@sha256:<64 hex>, got "${reference}"`);
  }
  return reference;
}

/**
 * Both digests must come from the same chart. Mutable tags are ignored, even
 * when the chart also supplies one, and only values safe for .env and shell
 * use are accepted.
 */
export function imageRef(values: unknown, path: string): string {
  let node: unknown = values;
  for (const key of path.split(".")) {
    node = node && typeof node === "object" ? (node as Record<string, unknown>)[key] : undefined;
  }
  const { registry, repository, digest } = (node ?? {}) as Record<string, unknown>;
  if (
    typeof registry !== "string" ||
    !REGISTRY.test(registry) ||
    typeof repository !== "string" ||
    !REPOSITORY.test(repository) ||
    typeof digest !== "string" ||
    !DIGEST.test(digest)
  ) {
    throw new Error(`Expected a registry, repository and sha256 digest at .${path}`);
  }
  return imageReference(`${registry}/${repository}@${digest}`);
}

/** The .env that CI tests and the published commands write, built from validated images. */
function envFile(hub: string, catalog: string): string {
  return [
    `RHDH_IMAGE=${imageReference(hub)}`,
    `CATALOG_INDEX_IMAGE=${imageReference(catalog)}`,
    "SEGMENT_TEST_MODE=true",
  ].join("\n");
}

export function pins(chartValues: string): string {
  const values: unknown = parse(chartValues);
  return envFile(imageRef(values, "image"), imageRef(values, "catalogIndex.image"));
}

/** A Compose project of its own, so a Test Day never reuses demo plugin volumes. */
export function demoProject(chart: string): string {
  if (!CHART.test(chart)) {
    throw new Error(`Expected an exact RC chart tag such as 2.2-164-CI, got "${chart}"`);
  }
  return `rhdh-test-day-${chart.toLowerCase().replace(/[^a-z0-9]+/gu, "-")}`;
}

/** Keeps shell options, variables and failures local to the pasted block. */
export function participantBlock(chart: string, commit: string, tool: string, env: string): string {
  if (!COMMIT.test(commit) || (tool !== "podman" && tool !== "docker")) {
    throw new Error("Invalid commit or tool");
  }
  const project = demoProject(chart);
  const unset = [...UNSET, ...(tool === "podman" ? PODMAN_UNSET : [])]
    .sort((a, b) => a.localeCompare(b))
    .join(" ");
  const makeArgs = `OVERLAYS=demo TOOL=${tool} DEMO_PROJECT_NAME=${project}`;
  // The block changes into the checkout, but every printed command runs from the
  // participant's own shell, where the subshell's cd is gone.
  const task = (name: string) => `make ${name} ${makeArgs}`;
  const followUp = (name: string) => `make -C rhdh-test-day ${name} ${makeArgs}`;
  // A stale host value would override the .env that the block pinned.
  const sanitised = (command: string) => `(unset ${unset}; ${command})`;
  return `# RHDH Local Test Day: chart ${chart}
(
set -euo pipefail
test ! -e rhdh-test-day || { echo "rhdh-test-day already exists. Choose a new directory." >&2; exit 1; }
unset ${unset}
running="$(${tool} ps -a --format '{{.Names}}')"
for name in ${INSTANCE_CONTAINERS.join(" ")}; do
  if grep -qx "$name" <<<"$running"; then
    echo "The $name container already exists. Every RHDH Local instance uses port 7007." >&2
    echo "Stop that instance from its own directory with make down, using its OVERLAYS and TOOL, then rerun this block." >&2
    exit 1
  fi
done
git clone https://github.com/redhat-developer/rhdh-local.git rhdh-test-day
cd rhdh-test-day
git checkout --detach ${commit}
set -C
cat > .env <<'RHDH_TEST_DAY_ENV'
${env}
RHDH_TEST_DAY_ENV
test_day_volumes="$(${tool} volume ls -q --filter label=com.docker.compose.project=${project})"
if [ -n "$test_day_volumes" ]; then
  echo "Volumes for ${project} already exist. Remove them, then start the demo with:" >&2
  echo "  ${followUp("clean")}" >&2
  echo "  ${sanitised(followUp("start"))}" >&2
  echo "Do not rerun this block: it refuses an existing rhdh-test-day directory." >&2
  exit 1
fi
${task("start")}
echo
echo "RHDH Local is starting at http://localhost:7007. From any directory:"
echo "  ${sanitised(followUp("start"))}"
echo "  ${followUp("logs")}"
echo "  ${followUp("down")}"
echo "  ${followUp("clean")}"
)
`;
}

/**
 * The published Test Day snippet. It only formats the tuple that CI tested, so
 * every participant gets the images that the workflow already verified.
 */
export function testDayCommands(
  chart: string,
  commit: string,
  hub: string,
  catalog: string,
): string {
  if (!COMMIT.test(commit)) throw new Error(`Expected a 40-hex commit, got "${commit}"`);
  const env = envFile(hub, catalog);
  const project = demoProject(chart);
  return [
    `## RHDH Local Test Day: chart ${chart}`,
    "",
    `CI started the demo with these images on AMD64 and ARM64 at commit \`${commit}\`, including Guest sign-in, the loaded plugins, Extensions and the Filecheck results.`,
    "",
    `Participants need \`git\`, \`make\`, and Podman or Docker with Compose support, as in the RHDH Local prerequisites; they do not need Node.js or Helm. Every RHDH Local instance publishes port 7007, so ask them to stop any other instance first: the block stops when the \`rhdh\` or \`rhdh-demo\` container still exists.`,
    "",
    `Copy one block below. It clones RHDH Local into a new \`rhdh-test-day\` directory, checks out the tested commit, writes a \`.env\` with the tested image digests, and starts the demo under its own Compose project, \`${project}\`. It stops instead of overwriting an existing directory or \`.env\`, and it refuses to start while volumes from an earlier Test Day run still exist. Every command it prints runs \`make -C rhdh-test-day\`, so it works from any directory.`,
    "",
    "### Podman",
    "",
    "```bash",
    participantBlock(chart, commit, "podman", env).trimEnd(),
    "```",
    "",
    "### Docker",
    "",
    "```bash",
    participantBlock(chart, commit, "docker", env).trimEnd(),
    "```",
    "",
  ].join("\n");
}

async function main(args: string[]): Promise<number> {
  const [chart, flag] = args;
  if (
    !chart ||
    !CHART.test(chart) ||
    args.length !== 2 ||
    (flag !== "--env" && flag !== "--commands")
  ) {
    console.error(
      "Usage: node scripts/prepare-test-day.ts <exact RC chart tag, e.g. 2.2-164-CI> --env|--commands",
    );
    return 1;
  }
  if (flag === "--commands") {
    const { RHDH_IMAGE: hub, CATALOG_INDEX_IMAGE: catalog, COMMIT: commit } = process.env;
    if (hub === undefined || catalog === undefined || commit === undefined) {
      console.error("Set RHDH_IMAGE, CATALOG_INDEX_IMAGE and COMMIT to the tuple CI tested");
      return 1;
    }
    process.stdout.write(testDayCommands(chart, commit, hub, catalog));
    return 0;
  }
  console.log(pins(await chartValues(chart)));
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
