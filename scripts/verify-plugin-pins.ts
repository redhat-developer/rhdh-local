#!/usr/bin/env node
/**
 * Fails when a plugin pinned to bs_X.Y.Z__ was built for another Backstage
 * version than the selected RHDH image.
 *
 *   node scripts/verify-plugin-pins.ts IMAGE [--demo [--orchestrator]]
 *
 * It checks the plugin configuration the installer will use, following the
 * precedence in prepare-and-install-dynamic-plugins.sh, relative to the
 * repository root. With --demo it checks the files the demo renders instead:
 * the default list, configs/demo/plugins and, with --orchestrator, the
 * Orchestrator plugins.
 * The plugins of the files it includes from the repository are checked as well;
 * includes the installer reads from the image are skipped.
 * The image must be pulled first. TOOL selects podman (default) or docker.
 * Product images expose BACKSTAGE_VERSION. Community images only identify their
 * source revision, so its backstage.json is read instead of a moving branch.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

interface ImageConfig {
  Env?: string[] | null;
  Labels?: Record<string, string> | null;
}

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/u;
const REVISION = /^[0-9a-f]{40}$/u;
const PIN = /:bs_([^_]+)__/u;

const DYNAMIC_PLUGINS_OVERRIDE = "configs/dynamic-plugins/dynamic-plugins.override.yaml";
const DYNAMIC_PLUGINS_LEGACY = "configs/dynamic-plugins.yaml";
const DYNAMIC_PLUGINS_DEFAULT = "configs/dynamic-plugins/dynamic-plugins.yaml";
const DEMO_PLUGINS = "configs/demo/plugins";
const ORCHESTRATOR_PLUGINS = "orchestrator/configs/dynamic-plugins/dynamic-plugins.yaml";
// The installer runs in /opt/app-root/src, where the container mounts the
// repository.
const INSTALLER_ROOT = "/opt/app-root/src/";

export function versionFromEnv(config: ImageConfig): string | undefined {
  const entry = config.Env?.find((value) => value.startsWith("BACKSTAGE_VERSION="));
  return entry?.slice("BACKSTAGE_VERSION=".length) || undefined;
}

export function revisionFromLabels(config: ImageConfig): string | undefined {
  const revision = config.Labels?.["org.opencontainers.image.revision"];
  return revision && REVISION.test(revision) ? revision : undefined;
}

/**
 * Returns whether the path is a regular file or a symlink to one, like the
 * installer's `-f` test.
 */
export function isRegularFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

/**
 * Returns the plugin configuration file the installer uses, following the same
 * precedence as prepare-and-install-dynamic-plugins.sh: the override file, then
 * the deprecated legacy file, then the default plugin list.
 */
export function pluginConfigFiles(root: string): string[] {
  for (const file of [DYNAMIC_PLUGINS_OVERRIDE, DYNAMIC_PLUGINS_LEGACY]) {
    const path = join(root, file);
    if (isRegularFile(path)) return [path];
  }
  return [join(root, DYNAMIC_PLUGINS_DEFAULT)];
}

/**
 * Returns the files scripts/prepare-demo.ts renders into the demo list. The
 * demo ignores the override, so the default list is always the base.
 */
export function demoConfigFiles(
  root: string,
  demoPluginFiles: string[],
  orchestrator: boolean,
): string[] {
  return [
    join(root, DYNAMIC_PLUGINS_DEFAULT),
    ...demoPluginFiles
      .filter((name) => name.endsWith(".yaml"))
      .sort((a, b) => a.localeCompare(b))
      .map((name) => join(root, DEMO_PLUGINS, name)),
    ...(orchestrator ? [join(root, ORCHESTRATOR_PLUGINS)] : []),
  ];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Maps an include entry to the file the installer reads from the repository. */
function includePath(entry: string, root: string): string | undefined {
  if (entry.startsWith(INSTALLER_ROOT)) return join(root, entry.slice(INSTALLER_ROOT.length));
  // Other absolute paths exist in the image, not in the repository.
  return isAbsolute(entry) ? undefined : join(root, entry);
}

/**
 * Returns the repository files whose plugins the installer adds to the
 * configuration, and the include entries it cannot read from the repository.
 * Like the installer, includes are resolved against the repository root and
 * followed one level deep. Throws when the text is not YAML with an `includes`
 * list.
 */
export function includedConfigFiles(
  text: string,
  root: string,
  isFile: (path: string) => boolean,
): { files: string[]; skipped: string[] } {
  const document: unknown = parse(text);
  if (!isRecord(document) || Array.isArray(document)) throw new Error("not a YAML mapping");
  const includes = document["includes"];
  // The installer treats a missing or empty `includes` as no includes.
  if (includes === undefined || includes === null) return { files: [], skipped: [] };
  if (!Array.isArray(includes)) throw new Error("`includes` is not a list");
  const files = new Set<string>();
  const skipped = new Set<string>();
  for (const entry of includes) {
    const path = typeof entry === "string" ? includePath(entry, root) : undefined;
    if (path === undefined || !isFile(path)) {
      skipped.add(String(entry));
    } else {
      files.add(path);
    }
  }
  return { files: [...files], skipped: [...skipped] };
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

/** Reads the Backstage version of a pulled image, or explains why it cannot. */
async function imageBackstageVersion(image: string): Promise<string> {
  const tool = process.env.TOOL === "docker" ? "docker" : "podman";
  let output: string;
  try {
    output = execFileSync(tool, ["image", "inspect", image], { encoding: "utf8", stdio: "pipe" });
  } catch {
    throw new Error(`${tool} cannot inspect the image; pull it first`);
  }
  const [inspected] = JSON.parse(output) as { Config?: ImageConfig }[];
  const config = inspected?.Config ?? {};

  let version = versionFromEnv(config);
  if (!version) {
    const revision = revisionFromLabels(config);
    if (!revision) throw new Error("The image has no Backstage version or valid source revision");
    version = await backstageJsonVersion(revision);
  }
  const parts = VERSION.exec(version)?.slice(1).map(Number);
  if (!parts) throw new Error("The Backstage version of the image is not X.Y.Z");
  // Rebuilt from numbers, so text from the image or GitHub never reaches the output.
  return parts.join(".");
}

/** Reports the mismatched pins of one file; `text` is unset when it cannot be read. */
function reportFile(file: string, version: string): { text?: string; passed: boolean } {
  try {
    const text = readFileSync(file, "utf8");
    const pins = mismatchedPins(text, version);
    for (const pkg of pins) console.error(`${file}: ${pkg} does not match Backstage ${version}`);
    return { text, passed: pins.length === 0 };
  } catch (error) {
    console.error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
    return { passed: false };
  }
}

/** Checks the repository files that a plugin configuration includes, once each. */
function checkIncludes(
  file: string,
  text: string,
  root: string,
  version: string,
  checked: Set<string>,
): boolean {
  let includes: { files: string[]; skipped: string[] };
  try {
    includes = includedConfigFiles(text, root, isRegularFile);
  } catch (error) {
    console.error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
  for (const entry of includes.skipped) {
    console.log(`${file}: skipping include ${entry} (not a file in this repository)`);
  }
  let passed = true;
  for (const included of includes.files.filter((path) => !checked.has(path))) {
    checked.add(included);
    console.log(`Including plugins from ${included}`);
    if (!reportFile(included, version).passed) passed = false;
  }
  return passed;
}

/** Checks the given files and the repository files they include; returns true when all pass. */
function checkFiles(files: string[], root: string, version: string): boolean {
  let passed = true;
  const checked = new Set(files.map((file) => resolve(file)));
  for (const file of files) {
    const { text, passed: filePassed } = reportFile(file, version);
    const includesPassed = text === undefined || checkIncludes(file, text, root, version, checked);
    if (!filePassed || !includesPassed) passed = false;
  }
  return passed;
}

async function main(args: string[]): Promise<number> {
  // Arguments never reach the output, so they cannot forge log lines.
  const [image, ...flags] = args;
  const demo = flags[0] === "--demo";
  const orchestrator = demo && flags[1] === "--orchestrator";
  if (!image || flags.length > Number(demo) + Number(orchestrator)) {
    console.error("Usage: node scripts/verify-plugin-pins.ts IMAGE [--demo [--orchestrator]]");
    return 2;
  }
  const root = fileURLToPath(new URL("..", import.meta.url));
  const configFiles = demo
    ? demoConfigFiles(root, readdirSync(join(root, DEMO_PLUGINS)), orchestrator)
    : pluginConfigFiles(root);

  let version: string;
  try {
    version = await imageBackstageVersion(image);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  console.log(`Checking plugin pins against Backstage ${version}`);
  console.log(`Plugin configuration: ${configFiles.join(", ")}`);
  return checkFiles(configFiles, root, version) ? 0 : 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
