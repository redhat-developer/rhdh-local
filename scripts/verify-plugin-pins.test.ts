import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { mismatchedPins, revisionFromLabels, versionFromEnv } from "./verify-plugin-pins.ts";

const config = `
plugins:
  - package: 'oci://ghcr.io/example/quay:bs_1.57.1__1.40.0'
  - package: "oci://ghcr.io/example/old:bs_1.54.9__1.0.0!old"
  # - package: oci://ghcr.io/example/commented:bs_1.0.0__1.0.0
  - package: ref://unpinned
  - enabled: true
    package: oci://ghcr.io/example/commented-value:bs_1.0.0__1.0.0 # older
`;

describe("verify-plugin-pins", () => {
  it("reports only pins built for another Backstage version", () => {
    assert.deepEqual(mismatchedPins(config, "1.57.1"), [
      "oci://ghcr.io/example/old:bs_1.54.9__1.0.0!old",
      "oci://ghcr.io/example/commented-value:bs_1.0.0__1.0.0",
    ]);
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
