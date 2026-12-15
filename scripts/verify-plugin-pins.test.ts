import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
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
    const override = "configs/dynamic-plugins/dynamic-plugins.override.yaml";
    const legacy = "configs/dynamic-plugins.yaml";
    const fallback = "configs/dynamic-plugins/dynamic-plugins.yaml";
    const existing =
      (...files: string[]) =>
      (path: string) =>
        files.includes(path);
    assert.deepEqual(pluginConfigFiles(existing(override, legacy, fallback)), [override]);
    assert.deepEqual(pluginConfigFiles(existing(legacy, fallback)), [legacy]);
    assert.deepEqual(pluginConfigFiles(existing(fallback)), [fallback]);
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
});
