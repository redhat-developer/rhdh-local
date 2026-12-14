#!/usr/bin/env node
/**
 * Fails when a plugin pinned to bs_X.Y.Z__ was built for another Backstage
 * version than the selected RHDH image.
 *
 *   node scripts/verify-plugin-pins.ts IMAGE [plugin-config.yaml ...]
 *
 * The image must be pulled first. TOOL selects podman (default) or docker.
 * Product images expose BACKSTAGE_VERSION. Community images only identify their
 * source revision, so its backstage.json is read instead of a moving branch.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

interface ImageConfig {
  Env?: string[] | null;
  Labels?: Record<string, string> | null;
}

const VERSION = /^\d+\.\d+\.\d+$/u;
const REVISION = /^[0-9a-f]{40}$/u;
const PIN = /:bs_([^_]+)__/u;

export function versionFromEnv(config: ImageConfig): string | undefined {
  const entry = config.Env?.find((value) => value.startsWith("BACKSTAGE_VERSION="));
  return entry?.slice("BACKSTAGE_VERSION=".length) || undefined;
}

export function revisionFromLabels(config: ImageConfig): string | undefined {
  const revision = config.Labels?.["org.opencontainers.image.revision"];
  return revision && REVISION.test(revision) ? revision : undefined;
}

/** Reads the value of a `package:` line, or `- package:` for a list entry. */
function packageOf(line: string): string | undefined {
  let rest = line.trim();
  if (rest.startsWith("-")) rest = rest.slice(1).trimStart();
  if (!rest.startsWith("package:")) return undefined;
  const value = rest
    .slice("package:".length)
    .split("#")[0]
    ?.trim()
    .replace(/^['"]|['"]$/gu, "");
  return value || undefined;
}

/** Returns the pinned packages in a plugin configuration that do not match the version. */
export function mismatchedPins(text: string, version: string): string[] {
  return text
    .split("\n")
    .map(packageOf)
    .filter((pkg): pkg is string => pkg !== undefined)
    .filter((pkg) => {
      const pin = PIN.exec(pkg)?.[1];
      return pin !== undefined && pin !== version;
    });
}

async function backstageJsonVersion(revision: string): Promise<string> {
  const url = `https://raw.githubusercontent.com/redhat-developer/rhdh/${revision}/backstage.json`;
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`${url} returned ${response.status}`);
      const { version } = (await response.json()) as { version?: unknown };
      if (typeof version !== "string") throw new Error(`${url} has no version`);
      return version;
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }
}

async function main(args: string[]): Promise<number> {
  const [image, ...files] = args;
  if (!image) {
    console.error("Usage: node scripts/verify-plugin-pins.ts IMAGE [plugin-config.yaml ...]");
    return 2;
  }
  if (files.length === 0) files.push("configs/dynamic-plugins/dynamic-plugins.yaml");

  const tool = process.env.TOOL || "podman";
  const [inspected] = JSON.parse(
    execFileSync(tool, ["image", "inspect", image], { encoding: "utf8" }),
  ) as { Config?: ImageConfig }[];
  const config = inspected?.Config ?? {};

  let version = versionFromEnv(config);
  if (!version) {
    const revision = revisionFromLabels(config);
    if (!revision) {
      console.error(`No Backstage version or valid source revision in ${image}`);
      return 1;
    }
    version = await backstageJsonVersion(revision);
  }
  if (!VERSION.test(version)) {
    console.error(`The Backstage version of ${image} is not X.Y.Z`);
    return 1;
  }

  console.log(`Checking plugin pins against Backstage ${version} (${image})`);
  let failed = false;
  for (const file of files) {
    for (const pkg of mismatchedPins(readFileSync(file, "utf8"), version)) {
      console.error(`${file}: ${pkg} does not match Backstage ${version}`);
      failed = true;
    }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
