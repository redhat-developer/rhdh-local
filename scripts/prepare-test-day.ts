#!/usr/bin/env node
/**
 * Prints the RHDH Local Test Day commands for this commit and an exact release
 * candidate chart, or only the image pins for CI:
 *
 *   node scripts/prepare-test-day.ts 2.2-164-CI          # participant commands
 *   TOOL=docker node scripts/prepare-test-day.ts 2.2-164-CI
 *   node scripts/prepare-test-day.ts 2.2-164-CI --env    # pins for .env or $GITHUB_OUTPUT
 *
 * Requires Node.js 22.18+, `npm ci --ignore-scripts` and git. The chart is read
 * from the registry directly, so Helm is not needed.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import { parse } from "yaml";

const CHART = /^\d+\.\d+-\d+-CI$/u;
const REGISTRY = /^[a-z0-9.-]+(:\d+)?$/u;
const REPOSITORY = /^[a-z0-9._-]+(\/[a-z0-9._-]+)*$/u;
const DIGEST = /^sha256:[0-9a-f]{64}$/u;
const COMMIT = /^[0-9a-f]{40}$/u;
const VALUES = /^[^/]+\/values\.yaml$/u;
const CHART_REPOSITORY = "rhdh/chart";
const CHART_LAYER = "application/vnd.cncf.helm.chart.content.v1.tar+gzip";
// Absolute, so a writable directory early in PATH cannot shadow git, as in
// rhdh/scripts/lifecycle.ts. Linux and macOS both provide /usr/bin/git.
const GIT = "/usr/bin/git";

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
    const size = Number.parseInt(field(124, 136) || "0", 8);
    const start = offset + 512;
    if (VALUES.test(field(0, 100))) return tar.toString("utf8", start, start + size);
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
  return `${registry}/${repository}@${digest}`;
}

export function pins(chartValues: string): string {
  const values: unknown = parse(chartValues);
  return [
    `RHDH_IMAGE=${imageRef(values, "image")}`,
    `CATALOG_INDEX_IMAGE=${imageRef(values, "catalogIndex.image")}`,
    "SEGMENT_TEST_MODE=true",
  ].join("\n");
}

/** Keeps shell options, variables and failures local to the pasted block. */
export function participantBlock(chart: string, commit: string, tool: string, env: string): string {
  if (!CHART.test(chart) || !COMMIT.test(commit) || (tool !== "podman" && tool !== "docker")) {
    throw new Error("Invalid chart, commit or tool");
  }
  return `# RHDH Local Test Day: chart ${chart}
(
set -euo pipefail
test ! -e rhdh-test-day || { echo "rhdh-test-day already exists. Choose a new directory." >&2; exit 1; }
git clone https://github.com/redhat-developer/rhdh-local.git rhdh-test-day
cd rhdh-test-day
git checkout --detach ${commit}
unset RHDH_IMAGE CATALOG_INDEX_IMAGE LIGHTSPEED_CORE_IMAGE LIGHTSPEED_STACK_CONFIG CATALOG_ENTITIES_EXTRACT_DIR COMPOSE_FILE COMPOSE_ENV_FILES
set -C
cat > .env <<'RHDH_TEST_DAY_ENV'
${env}
RHDH_TEST_DAY_ENV
make start OVERLAYS=demo TOOL=${tool}
)
`;
}

async function main(args: string[]): Promise<number> {
  const [chart, flag] = args;
  if (!chart || !CHART.test(chart) || args.length > 2 || (flag !== undefined && flag !== "--env")) {
    console.error(
      "Usage: node scripts/prepare-test-day.ts <exact RC chart tag, e.g. 2.2-164-CI> [--env]",
    );
    return 1;
  }
  const tool = process.env.TOOL || "podman";
  if (tool !== "podman" && tool !== "docker") {
    console.error("Use TOOL=podman or TOOL=docker");
    return 1;
  }

  const values = await chartValues(chart);
  const env = pins(values);
  if (flag === "--env") {
    console.log(env);
    return 0;
  }
  const repository = fileURLToPath(new URL("..", import.meta.url));
  const commit = execFileSync(GIT, ["-C", repository, "rev-parse", "--verify", "HEAD^{commit}"], {
    encoding: "utf8",
  }).trim();
  process.stdout.write(participantBlock(chart, commit, tool, env));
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
