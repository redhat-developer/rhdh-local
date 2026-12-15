import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import {
  demoProject,
  participantBlock,
  pins,
  testDayCommands,
  valuesFromChartArchive,
} from "./prepare-test-day.ts";

const hubDigest = `sha256:${"1".repeat(64)}`;
const catalogDigest = `sha256:${"2".repeat(64)}`;
const hub = `quay.io/rhdh/hub@${hubDigest}`;
const catalog = `quay.io/rhdh/catalog@${catalogDigest}`;
const commit = "a".repeat(40);
const project = "rhdh-test-day-2-2-164-ci";
const values = `
image: {registry: quay.io, repository: rhdh/hub, digest: ${hubDigest}, tag: mutable}
catalogIndex:
  image: {registry: quay.io, repository: rhdh/catalog, digest: ${catalogDigest}}
`;
const env = `RHDH_IMAGE=${hub}
CATALOG_INDEX_IMAGE=${catalog}
SEGMENT_TEST_MODE=true`;

describe("prepare-test-day pins", () => {
  it("uses only the chart digests", () => {
    assert.equal(pins(values), env);
  });

  for (const [name, digest] of [
    ["hub", hubDigest],
    ["catalog index", catalogDigest],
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

  it("derives a Compose project from the chart", () => {
    assert.equal(demoProject("2.2-164-CI"), project);
    assert.equal(demoProject("2.2-1-CI"), "rhdh-test-day-2-2-1-ci");
    assert.throws(() => demoProject("2.2"), /exact RC chart tag/u);
  });
});

describe("prepare-test-day commands", () => {
  const markdown = testDayCommands("2.2-164-CI", commit, hub, catalog);

  it("publishes a Podman and a Docker block", () => {
    assert.match(markdown, /^## RHDH Local Test Day: chart 2\.2-164-CI$/mu);
    for (const [tool, heading] of [
      ["podman", "Podman"],
      ["docker", "Docker"],
    ] as const) {
      assert.ok(markdown.includes(`### ${heading}\n\n\`\`\`bash\n`), heading);
      assert.ok(markdown.includes(`TOOL=${tool} DEMO_PROJECT_NAME=${project}`), tool);
    }
    // Both blocks carry the tested commit and the exact .env that pins() writes.
    assert.equal(markdown.split(env).length - 1, 2);
    assert.equal(markdown.split(`git checkout --detach ${commit}`).length - 1, 2);
  });

  it("takes the images from the caller, not from the registry", () => {
    const real = globalThis.fetch;
    globalThis.fetch = () => {
      throw new Error("the commands must not reach the registry");
    };
    try {
      assert.ok(testDayCommands("2.2-164-CI", commit, hub, catalog).includes(hubDigest));
    } finally {
      globalThis.fetch = real;
    }
  });

  for (const bad of [
    "quay.io/rhdh/hub",
    "quay.io/rhdh/hub@sha256:abc",
    "quay.io/rhdh/hub@$(bad)",
    "/rhdh/hub@" + hubDigest,
    "quay.io/RHDH/hub@" + hubDigest,
  ]) {
    it(`rejects ${bad} as an image`, () => {
      assert.throws(
        () => testDayCommands("2.2-164-CI", commit, bad, catalog),
        /Expected registry\/repository@sha256/u,
      );
    });
  }

  it("rejects a commit that is not 40 hex characters", () => {
    assert.throws(
      () => testDayCommands("2.2-164-CI", "HEAD", hub, catalog),
      /Expected a 40-hex commit/u,
    );
  });
});

/** A minimal ustar archive; the reader needs only the name, the size and the type. */
function chartArchive(files: Record<string, string>): Buffer {
  const blocks = Object.entries(files).flatMap(([name, content]) => [
    chartHeader(name, Buffer.byteLength(content).toString(8).padStart(11, "0")),
    chartBody(content),
  ]);
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

function chartHeader(name: string, octalSize: string, type = "0"): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, "latin1");
  header.write(`${octalSize}\0`, 124, "latin1");
  header.write(type, 156, "latin1");
  return header;
}

function chartBody(content: string): Buffer {
  const body = Buffer.alloc(Math.ceil(Buffer.byteLength(content) / 512) * 512);
  body.write(content);
  return body;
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

  it("rejects a size field that is not octal", () => {
    const archive = gzipSync(
      Buffer.concat([chartHeader("chart/values.yaml", "0000000000z"), chartBody(values)]),
    );
    assert.throws(() => valuesFromChartArchive(archive), /unreadable size/u);
  });

  it("rejects a truncated entry", () => {
    // Declares 1024 bytes but the archive ends after the first 512-byte block.
    const archive = gzipSync(
      Buffer.concat([chartHeader("chart/values.yaml", "0000002000"), chartBody(values)]),
    );
    assert.throws(() => valuesFromChartArchive(archive), /archive is truncated/u);
  });

  it("rejects a non-regular values.yaml", () => {
    for (const type of ["2", "5", "x"]) {
      const archive = gzipSync(
        Buffer.concat([chartHeader("chart/values.yaml", "0000000005", type), chartBody(values)]),
      );
      assert.throws(() => valuesFromChartArchive(archive), /is not a regular file/u);
    }
  });

  it("accepts a NUL typeflag, as older archive writers emit", () => {
    const archive = gzipSync(
      Buffer.concat([
        chartHeader(
          "chart/values.yaml",
          Buffer.byteLength(values).toString(8).padStart(11, "0"),
          "\0",
        ),
        chartBody(values),
      ]),
    );
    assert.equal(valuesFromChartArchive(archive), values);
  });
});

describe("prepare-test-day participant block", () => {
  const dir = mkdtempSync(join(tmpdir(), "prepare-test-day-"));
  after(() => rmSync(dir, { recursive: true, force: true }));

  // Stub git, make and the container tool, but run the actual paste in Bash.
  const stub = (name: string, body: string) => {
    writeFileSync(join(dir, name), `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  const stale = {
    RHDH_IMAGE: "stale",
    CATALOG_INDEX_IMAGE: "stale",
    VERTEX_AI_CREDENTIALS_PATH: "/home/participant/credentials.json",
    COMPOSE_DISABLE_ENV_FILE: "1",
  };
  const paste = (extra: NodeJS.ProcessEnv = {}) =>
    spawnSync("bash", ["start.sh"], {
      cwd: dir,
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ...stale, ...extra },
      encoding: "utf8",
    });
  const calls = () => readFileSync(join(dir, "calls"), "utf8");
  const args = (tool: string) => `OVERLAYS=demo TOOL=${tool} DEMO_PROJECT_NAME=${project}`;
  // The tool answers the container check and the volume check, nothing else.
  const toolStub = (tool: string, running = "", volumes = "") =>
    `case "$*" in
  "ps -a --format {{.Names}}") printf '%s\\n' ${running} ;;
  "volume ls -q --filter label=com.docker.compose.project=${project}") printf '%s' ${volumes} ;;
  *) exit 1 ;;
esac`;
  const setup = ({
    tool = "docker",
    running = "",
    volumes = "",
    git = `case "$1" in
  clone) mkdir "$3" ;;
  checkout) [[ "$*" == "checkout --detach ${commit}" ]] ;;
  *) exit 1 ;;
esac`,
  }: { tool?: string; running?: string; volumes?: string; git?: string } = {}) => {
    const start = `start ${args(tool)}`;
    rmSync(join(dir, "rhdh-test-day"), { recursive: true, force: true });
    rmSync(join(dir, "calls"), { force: true });
    stub("git", git);
    stub(tool, toolStub(tool, running, volumes));
    stub(
      "make",
      [
        `printf '%s\\n' "$*" >> '${dir}/calls'`,
        // The block and the printed start command must hide every stale value.
        `[[ -z "\${RHDH_IMAGE:-}\${CATALOG_INDEX_IMAGE:-}\${VERTEX_AI_CREDENTIALS_PATH:-}\${COMPOSE_DISABLE_ENV_FILE:-}" ]]`,
        ...(tool === "podman" ? [`[[ -z "\${DOCKER_HOST:-}\${DOCKER_CONTEXT:-}" ]]`] : []),
        `[[ "$*" == "${start}" || "$*" == "-C rhdh-test-day ${start}" ]]`,
      ].join("\n"),
    );
    writeFileSync(join(dir, "start.sh"), participantBlock("2.2-164-CI", commit, tool, env));
  };

  it("clones the tested commit, writes the pins and starts the demo", () => {
    setup();
    assert.equal(paste().status, 0);
    assert.equal(readFileSync(join(dir, "rhdh-test-day/.env"), "utf8"), `${env}\n`);
    assert.equal(calls(), `start ${args("docker")}\n`);
  });

  it("never overwrites an existing directory or .env", () => {
    setup();
    assert.equal(paste().status, 0);
    writeFileSync(join(dir, "rhdh-test-day/.env"), "user settings\n");
    assert.notEqual(paste().status, 0);
    assert.equal(readFileSync(join(dir, "rhdh-test-day/.env"), "utf8"), "user settings\n");

    setup({
      git: 'case "$1" in\n  clone) mkdir "$3"; echo "user settings" > "$3/.env" ;;\n  *) ;;\nesac',
    });
    assert.notEqual(paste().status, 0);
    assert.equal(readFileSync(join(dir, "rhdh-test-day/.env"), "utf8"), "user settings\n");
  });

  it("refuses to reuse the volumes of an earlier run", () => {
    setup({ volumes: "test-day-volume" });
    const result = paste();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Volumes for rhdh-test-day-2-2-164-ci already exist/u);
    assert.ok(result.stderr.includes(`make -C rhdh-test-day clean ${args("docker")}`));
    assert.match(result.stderr, /\(unset .+; make -C rhdh-test-day start /u);
    assert.match(result.stderr, /Do not rerun this block/u);
    assert.equal(existsSync(join(dir, "calls")), false);
  });

  it("refuses to run beside another RHDH Local instance", () => {
    for (const [tool, name] of [
      ["docker", "rhdh"],
      ["docker", "rhdh-demo"],
      ["podman", "rhdh"],
      ["podman", "rhdh-demo"],
    ] as const) {
      setup({ tool, running: name });
      const result = paste();
      assert.notEqual(result.status, 0, `${tool} ${name}`);
      assert.match(result.stderr, new RegExp(`The ${name} container already exists`, "u"));
      assert.match(result.stderr, /port 7007/u);
      assert.match(result.stderr, /make down/u);
      assert.equal(existsSync(join(dir, "rhdh-test-day")), false, `${tool} ${name}`);
      assert.equal(existsSync(join(dir, "calls")), false, `${tool} ${name}`);
    }
  });

  it("matches the instance container names exactly", () => {
    setup({ running: "rhdh-plugins-installer lightspeed-core rhdh-old" });
    assert.equal(paste().status, 0);
  });

  it("prints follow-up commands that work from any directory", () => {
    setup();
    const result = paste();
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /cd rhdh-test-day/u);
    for (const target of ["logs", "down", "clean"]) {
      assert.ok(
        result.stdout.includes(`make -C rhdh-test-day ${target} ${args("docker")}`),
        target,
      );
    }
  });

  it("prints a restart command that hides the caller's stale values", () => {
    setup();
    const result = paste();
    assert.equal(result.status, 0, result.stderr);
    const restart = result.stdout
      .split("\n")
      .find((line) => line.includes("make -C rhdh-test-day start"));
    assert.ok(restart, result.stdout);
    rmSync(join(dir, "calls"), { force: true });
    const rerun = spawnSync("bash", ["-c", restart.trim()], {
      cwd: dir,
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ...stale },
      encoding: "utf8",
    });
    assert.equal(rerun.status, 0, rerun.stderr);
    assert.equal(calls(), `-C rhdh-test-day start ${args("docker")}\n`);
  });

  it("unsets the Docker endpoint variables for Podman only", () => {
    const unset = (block: string) => block.match(/^unset (.+)$/mu)?.[1]?.split(" ") ?? [];
    const podman = participantBlock("2.2-164-CI", commit, "podman", env);
    const docker = participantBlock("2.2-164-CI", commit, "docker", env);
    for (const name of ["DOCKER_CONTEXT", "DOCKER_HOST"]) {
      assert.ok(unset(podman).includes(name), name);
      assert.ok(!unset(docker).includes(name), name);
    }
  });

  it("keeps another engine's endpoint away from podman compose", () => {
    setup({ tool: "podman" });
    const result = paste({
      DOCKER_HOST: "unix:///run/other-engine.sock",
      DOCKER_CONTEXT: "other",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(calls(), `start ${args("podman")}\n`);
  });

  it("unsets every variable the Compose files interpolate", () => {
    const block = participantBlock("2.2-164-CI", commit, "podman", env);
    const unset = block.match(/^unset (.+)$/mu)?.[1]?.split(" ") ?? [];
    const repository = fileURLToPath(new URL("..", import.meta.url));
    for (const file of ["compose.yaml", "compose-demo.yaml"]) {
      const compose = readFileSync(join(repository, file), "utf8");
      for (const [, name = ""] of compose.matchAll(/\$\{([A-Z0-9_]+)/gu)) {
        assert.ok(unset.includes(name), `${file} interpolates ${name}`);
      }
    }
    for (const name of [
      "COMPOSE_DISABLE_ENV_FILE",
      "COMPOSE_ENV_FILES",
      "COMPOSE_FILE",
      "COMPOSE_PROJECT_NAME",
      "COMPOSE_PROFILES",
      "VERTEX_AI_CREDENTIALS_PATH",
    ]) {
      assert.ok(unset.includes(name), name);
    }
  });
});
