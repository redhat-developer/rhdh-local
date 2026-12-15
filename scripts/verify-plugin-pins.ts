#!/usr/bin/env node
/**
 * Fails when a plugin pinned to bs_X.Y.Z__ was built for another Backstage
 * version than the selected RHDH image.
 *
 *   node scripts/verify-plugin-pins.ts IMAGE [plugin-config.yaml ...]
 *
 * Without file arguments the plugin configuration the installer will use is
 * checked, following the precedence in prepare-and-install-dynamic-plugins.sh,
 * relative to the repository root.
 * The image must be pulled first. TOOL selects podman (default) or docker.
 * Product images expose BACKSTAGE_VERSION. Community images only identify their
 * source revision, so its backstage.json is read instead of a moving branch.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

interface ImageConfig {
  Env?: string[] | null;
  Labels?: Record<string, string> | null;
}

const VERSION = /^\d+\.\d+\.\d+$/u;
const REVISION = /^[0-9a-f]{40}$/u;
const PIN = /:bs_([^_]+)__/u;

const DYNAMIC_PLUGINS_OVERRIDE = "configs/dynamic-plugins/dynamic-plugins.override.yaml";
const DYNAMIC_PLUGINS_LEGACY = "configs/dynamic-plugins.yaml";
const DYNAMIC_PLUGINS_DEFAULT = "configs/dynamic-plugins/dynamic-plugins.yaml";

export function versionFromEnv(config: ImageConfig): string | undefined {
  const entry = config.Env?.find((value) => value.startsWith("BACKSTAGE_VERSION="));
  return entry?.slice("BACKSTAGE_VERSION=".length) || undefined;
}

export function revisionFromLabels(config: ImageConfig): string | undefined {
  const revision = config.Labels?.["org.opencontainers.image.revision"];
  return revision && REVISION.test(revision) ? revision : undefined;
}

/**
 * Returns the plugin configuration file(s) the installer uses, following the
 * same precedence as prepare-and-install-dynamic-plugins.sh: the override file,
 * then the deprecated legacy file, then the default plugin list.
 */
export function pluginConfigFiles(exists: (path: string) => boolean): string[] {
  for (const file of [DYNAMIC_PLUGINS_OVERRIDE, DYNAMIC_PLUGINS_LEGACY]) {
    if (exists(file)) return [file];
  }
  return [DYNAMIC_PLUGINS_DEFAULT];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Returns the pinned packages in a plugin configuration that do not match the
 * version. Throws when the text is not YAML with a `plugins` list.
 */
export function mismatchedPins(text: string, version: string): string[] {
  const document: unknown = parse(text);
  if (!isRecord(document) || Array.isArray(document)) throw new Error("not a YAML mapping");
  const plugins = document["plugins"];
  // User override files may only set `includes` and keep the default plugin list.
  if (plugins === undefined || plugins === null) return [];
  if (!Array.isArray(plugins)) throw new Error("`plugins` is not a list");
  const packages = plugins.map((entry: unknown, index) => {
    const pkg = isRecord(entry) ? entry["package"] : undefined;
    if (typeof pkg !== "string") throw new Error(`plugins[${index}] has no package`);
    return pkg;
  });
  return packages.filter((pkg) => {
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
  const root = fileURLToPath(new URL("..", import.meta.url));
  const configFiles =
    files.length > 0
      ? files
      : pluginConfigFiles((file) => existsSync(join(root, file))).map((file) => join(root, file));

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
  console.log(`Plugin configuration: ${configFiles.join(", ")}`);
  let failed = false;
  for (const file of configFiles) {
    let pins: string[];
    try {
      pins = mismatchedPins(readFileSync(file, "utf8"), version);
    } catch (error) {
      console.error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
      failed = true;
      continue;
    }
    for (const pkg of pins) {
      console.error(`${file}: ${pkg} does not match Backstage ${version}`);
      failed = true;
    }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
