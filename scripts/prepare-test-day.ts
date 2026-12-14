#!/usr/bin/env node
/**
 * Prints the RHDH Local Test Day commands for this commit and an exact release
 * candidate chart, or only the image pins for CI:
 *
 *   node scripts/prepare-test-day.ts 2.2-164-CI          # participant commands
 *   TOOL=docker node scripts/prepare-test-day.ts 2.2-164-CI
 *   node scripts/prepare-test-day.ts 2.2-164-CI --env    # pins for .env or $GITHUB_OUTPUT
 *
 * Requires Node.js 22.18+, `npm ci`, helm and git.
 */
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const CHART = /^\d+\.\d+-\d+-CI$/u;
const REGISTRY = /^[a-z0-9.-]+(:\d+)?$/u;
const REPOSITORY = /^[a-z0-9._-]+(\/[a-z0-9._-]+)*$/u;
const DIGEST = /^sha256:[0-9a-f]{64}$/u;
const COMMIT = /^[0-9a-f]{40}$/u;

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
    typeof registry !== "string" || !REGISTRY.test(registry) ||
    typeof repository !== "string" || !REPOSITORY.test(repository) ||
    typeof digest !== "string" || !DIGEST.test(digest)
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

function main(args: string[]): number {
  const [chart, flag] = args;
  if (!chart || !CHART.test(chart) || args.length > 2 || (flag !== undefined && flag !== "--env")) {
    console.error("Usage: node scripts/prepare-test-day.ts <exact RC chart tag, e.g. 2.2-164-CI> [--env]");
    return 1;
  }
  const tool = process.env.TOOL || "podman";
  if (tool !== "podman" && tool !== "docker") {
    console.error("Use TOOL=podman or TOOL=docker");
    return 1;
  }

  const values = execFileSync("helm", ["show", "values", "oci://quay.io/rhdh/chart", "--version", chart], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  const env = pins(values);
  if (flag === "--env") {
    console.log(env);
    return 0;
  }
  const repository = fileURLToPath(new URL("..", import.meta.url));
  const commit = execFileSync("git", ["-C", repository, "rev-parse", "--verify", "HEAD^{commit}"], {
    encoding: "utf8",
  }).trim();
  process.stdout.write(participantBlock(chart, commit, tool, env));
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
