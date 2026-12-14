import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { gzipSync } from "node:zlib";

import { participantBlock, pins, valuesFromChartArchive } from "./prepare-test-day.ts";

const hub = `sha256:${"1".repeat(64)}`;
const catalog = `sha256:${"2".repeat(64)}`;
const commit = "a".repeat(40);
const values = `
image: {registry: quay.io, repository: rhdh/hub, digest: ${hub}, tag: mutable}
catalogIndex:
  image: {registry: quay.io, repository: rhdh/catalog, digest: ${catalog}}
`;
const env = `RHDH_IMAGE=quay.io/rhdh/hub@${hub}
CATALOG_INDEX_IMAGE=quay.io/rhdh/catalog@${catalog}
SEGMENT_TEST_MODE=true`;

describe("prepare-test-day pins", () => {
  it("uses only the chart digests", () => {
    assert.equal(pins(values), env);
  });

  for (const [name, digest] of [
    ["hub", hub],
    ["catalog index", catalog],
  ] as const) {
    for (const bad of ["missing", "sha256:abc", "$(bad)"]) {
      it(`rejects ${bad} as the ${name} digest`, () => {
        assert.throws(
          () => pins(values.replace(digest, bad)),
          /Expected a registry, repository and sha256 digest/u,
        );
      });
    }
  }

  it("rejects unsafe arguments", () => {
    assert.throws(() => participantBlock("2.2", commit, "podman", env));
    assert.throws(() => participantBlock("2.2-164-CI", "HEAD", "podman", env));
    assert.throws(() => participantBlock("2.2-164-CI", commit, "nerdctl", env));
  });
});

/** A minimal ustar archive; the reader needs only the name and the size. */
function chartArchive(files: Record<string, string>): Buffer {
  const blocks = Object.entries(files).flatMap(([name, content]) => {
    const header = Buffer.alloc(512);
    header.write(name, 0, "latin1");
    header.write(`${Buffer.byteLength(content).toString(8).padStart(11, "0")}\0`, 124, "latin1");
    header.write("0", 156, "latin1");
    const body = Buffer.alloc(Math.ceil(Buffer.byteLength(content) / 512) * 512);
    body.write(content);
    return [header, body];
  });
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

describe("prepare-test-day chart archive", () => {
  it("reads the top-level values.yaml", () => {
    const archive = chartArchive({
      "chart/Chart.yaml": "name: chart\n".repeat(60),
      "chart/charts/sub/values.yaml": "sub: true\n",
      "chart/values.yaml": values,
    });
    assert.equal(valuesFromChartArchive(archive), values);
  });

  it("fails without values.yaml", () => {
    assert.throws(
      () => valuesFromChartArchive(chartArchive({ "chart/Chart.yaml": "x" })),
      /no values.yaml/u,
    );
  });
});

describe("prepare-test-day participant block", () => {
  const dir = mkdtempSync(join(tmpdir(), "prepare-test-day-"));
  after(() => rmSync(dir, { recursive: true, force: true }));

  // Stub git and make, but run the actual paste in Bash.
  const stub = (name: string, body: string) => {
    writeFileSync(join(dir, name), `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  stub(
    "git",
    `case "$1" in\n  clone) mkdir "$3" ;;\n  checkout) [[ "$*" == "checkout --detach ${commit}" ]] ;;\n  *) exit 1 ;;\nesac`,
  );
  stub(
    "make",
    `[[ "$*" == "start OVERLAYS=demo TOOL=docker" && -z "\${RHDH_IMAGE:-}" ]]\ntouch started`,
  );
  writeFileSync(join(dir, "start.sh"), participantBlock("2.2-164-CI", commit, "docker", env));
  const paste = () =>
    spawnSync("bash", ["start.sh"], {
      cwd: dir,
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, RHDH_IMAGE: "stale" },
      encoding: "utf8",
    });

  it("clones the commit, writes the pins and starts the demo", () => {
    assert.equal(paste().status, 0);
    assert.equal(readFileSync(join(dir, "rhdh-test-day/.env"), "utf8"), `${env}\n`);
    assert.ok(existsSync(join(dir, "rhdh-test-day/started")));
  });

  it("never overwrites an existing directory or .env", () => {
    writeFileSync(join(dir, "rhdh-test-day/.env"), "user settings\n");
    assert.notEqual(paste().status, 0);
    assert.equal(readFileSync(join(dir, "rhdh-test-day/.env"), "utf8"), "user settings\n");

    rmSync(join(dir, "rhdh-test-day"), { recursive: true });
    stub(
      "git",
      'case "$1" in\n  clone) mkdir "$3"; echo "user settings" > "$3/.env" ;;\n  *) ;;\nesac',
    );
    assert.notEqual(paste().status, 0);
    assert.equal(readFileSync(join(dir, "rhdh-test-day/.env"), "utf8"), "user settings\n");
  });
});
