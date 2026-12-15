import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  demoConfigFiles,
  includedConfigFiles,
  mismatchedPins,
  pluginConfigFiles,
  revisionFromLabels,
  versionFromEnv,
} from "./verify-plugin-pins.ts";

const config = `
plugins:
  - package: 'oci://ghcr.io/example/quay:bs_1.57.1__1.40.0'
  - package: "oci://ghcr.io/example/old:bs_1.54.9__1.0.0!old"
  # - package: oci://ghcr.io/example/commented:bs_1.0.0__1.0.0
  - package: ref://unpinned
  - enabled: true
    package: oci://ghcr.io/example/commented-value:bs_1.0.0__1.0.0 # older
`;

const folded = `
plugins:
  - package: >-
      oci://ghcr.io/example/folded:bs_1.54.9__1.0.0
  - package: oci://ghcr.io/example/current:bs_1.57.1__1.0.0
`;

const unrelated = `
includes:
  - dynamic-plugins.default.yaml
pluginConfig:
  package: oci://ghcr.io/example/not-a-plugin:bs_1.0.0__1.0.0
plugins:
  - package: oci://ghcr.io/example/current:bs_1.57.1__1.0.0
`;

describe("verify-plugin-pins", () => {
  it("reports only pins built for another Backstage version", () => {
    assert.deepEqual(mismatchedPins(config, "1.57.1"), [
      "oci://ghcr.io/example/old:bs_1.54.9__1.0.0!old",
      "oci://ghcr.io/example/commented-value:bs_1.0.0__1.0.0",
    ]);
  });

  it("reports pins written as folded scalars", () => {
    assert.deepEqual(mismatchedPins(folded, "1.57.1"), [
      "oci://ghcr.io/example/folded:bs_1.54.9__1.0.0",
    ]);
  });

  it("ignores package keys outside the plugins list", () => {
    assert.deepEqual(mismatchedPins(unrelated, "1.57.1"), []);
    assert.deepEqual(mismatchedPins("includes:\n  - dynamic-plugins.default.yaml\n", "1.57.1"), []);
  });

  it("rejects malformed YAML and a plugins value that is not a list", () => {
    assert.throws(() => mismatchedPins("plugins: [\n", "1.57.1"));
    assert.throws(
      () => mismatchedPins("plugins: oci://ghcr.io/example\n", "1.57.1"),
      /not a list/u,
    );
    assert.throws(() => mismatchedPins("- package: oci://ghcr.io/example\n", "1.57.1"), /mapping/u);
    assert.throws(() => mismatchedPins("plugins:\n  - enabled: true\n", "1.57.1"), /no package/u);
  });

  it("selects the plugin configuration the installer uses", () => {
    const root = mkdtempSync(join(tmpdir(), "verify-plugin-pins-"));
    const override = join(root, "configs/dynamic-plugins/dynamic-plugins.override.yaml");
    const legacy = join(root, "configs/dynamic-plugins.yaml");
    const fallback = join(root, "configs/dynamic-plugins/dynamic-plugins.yaml");
    try {
      mkdirSync(join(root, "configs/dynamic-plugins"), { recursive: true });
      writeFileSync(fallback, "plugins: []\n");
      assert.deepEqual(pluginConfigFiles(root), [fallback]);

      // A directory is not a regular file, so the installer falls back.
      mkdirSync(override);
      assert.deepEqual(pluginConfigFiles(root), [fallback]);
      writeFileSync(legacy, "plugins: []\n");
      assert.deepEqual(pluginConfigFiles(root), [legacy]);

      rmSync(legacy);
      assert.deepEqual(pluginConfigFiles(root), [fallback]);

      rmSync(override, { recursive: true });
      writeFileSync(override, "plugins: []\n");
      assert.deepEqual(pluginConfigFiles(root), [override]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("checks the plugins of files included from the repository", () => {
    const root = "/repo";
    const included = join(root, "configs/dynamic-plugins/dynamic-plugins.yaml");
    const contents = new Map([
      [
        included,
        `plugins:
  - package: oci://quay.io/rhdh/plugin:bs_1.54.9__1.0.0
`,
      ],
    ]);
    const override = `includes:
  - dynamic-plugins.default.yaml
  - /opt/app-root/src/dynamic-plugins-root/dynamic-plugins.extensions.yaml
  - configs/dynamic-plugins/dynamic-plugins.yaml
  - /opt/app-root/src/configs/dynamic-plugins/dynamic-plugins.yaml
`;
    const { files, skipped } = includedConfigFiles(override, root, (path) => contents.has(path));
    assert.deepEqual(files, [included]);
    assert.deepEqual(skipped, [
      "dynamic-plugins.default.yaml",
      "/opt/app-root/src/dynamic-plugins-root/dynamic-plugins.extensions.yaml",
    ]);
    assert.deepEqual(mismatchedPins(contents.get(included)!, "1.57.1"), [
      "oci://quay.io/rhdh/plugin:bs_1.54.9__1.0.0",
    ]);
  });

  it("rejects an includes value that is not a list", () => {
    const isFile = () => true;
    assert.throws(
      () => includedConfigFiles("includes: configs/dynamic-plugins.yaml\n", "/repo", isFile),
      /not a list/u,
    );
    assert.throws(
      () => includedConfigFiles("- dynamic-plugins.default.yaml\n", "/repo", isFile),
      /mapping/u,
    );
    assert.deepEqual(includedConfigFiles("includes:\n", "/repo", isFile), {
      files: [],
      skipped: [],
    });
  });

  it("reads the version from product images", () => {
    assert.equal(versionFromEnv({ Env: ["PATH=/bin", "BACKSTAGE_VERSION=1.57.1"] }), "1.57.1");
    assert.equal(versionFromEnv({ Env: null }), undefined);
  });

  it("accepts only full source revisions from community images", () => {
    const revision = "1465c127116d7969b9c9132c70c49cad2ae8643c";
    const label = "org.opencontainers.image.revision";
    assert.equal(revisionFromLabels({ Labels: { [label]: revision } }), revision);
    assert.equal(revisionFromLabels({ Labels: { [label]: "main" } }), undefined);
    assert.equal(revisionFromLabels({}), undefined);
  });

  it("selects the files the demo renders", () => {
    const names = ["segment.yaml", "README.md", "scorecard.yaml"];
    assert.deepEqual(demoConfigFiles("/repo", names, false), [
      "/repo/configs/dynamic-plugins/dynamic-plugins.yaml",
      "/repo/configs/demo/plugins/scorecard.yaml",
      "/repo/configs/demo/plugins/segment.yaml",
    ]);
    assert.equal(
      demoConfigFiles("/repo", names, true).at(-1),
      "/repo/orchestrator/configs/dynamic-plugins/dynamic-plugins.yaml",
    );
  });
});
