import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { parseConfig, renderDemoConfig, type Source } from "./prepare-demo.ts";

const source = (file: string, text: string): Source => ({ file, config: parseConfig(file, text) });
const base = source(
  "base.yaml",
  "includes: [dynamic-plugins.default.yaml]\nplugins:\n  - package: ref://a\n    enabled: true\n",
);

describe("prepare-demo", () => {
  it("keeps the includes and appends the demo plugins to the main list", () => {
    const demo = source("demo.yaml", "plugins:\n  - package: ref://b\n    enabled: false\n");
    assert.deepEqual(renderDemoConfig(base, [demo]), {
      includes: ["dynamic-plugins.default.yaml"],
      plugins: [
        { package: "ref://a", enabled: true },
        { package: "ref://b", enabled: false },
      ],
    });
  });

  it("rejects a package listed twice", () => {
    const demo = source("demo.yaml", "plugins:\n  - package: ref://a\n");
    assert.throws(
      () => renderDemoConfig(base, [demo]),
      /ref:\/\/a is in both base.yaml and demo.yaml/u,
    );
  });

  it("requires the catalog index defaults", () => {
    assert.throws(
      () => renderDemoConfig(source("base.yaml", "plugins: []\n"), []),
      /must include dynamic-plugins.default.yaml/u,
    );
  });

  it("rejects files without a plugins list or with an entry without a package", () => {
    assert.throws(() => parseConfig("x.yaml", "includes: []\n"), /no "plugins" list/u);
    assert.throws(() => parseConfig("x.yaml", "plugins:\n  - enabled: true\n"), /needs a package/u);
  });

  it("renders the repository configuration without duplicates", () => {
    const dir = "configs/demo/plugins";
    const read = (file: string) => source(file, readFileSync(file, "utf8"));
    const fragments = readdirSync(dir).map((name) => read(`${dir}/${name}`));
    fragments.push(read("orchestrator/configs/dynamic-plugins/dynamic-plugins.yaml"));
    const rendered = renderDemoConfig(
      read("configs/dynamic-plugins/dynamic-plugins.yaml"),
      fragments,
    );
    assert.ok(
      rendered.plugins.some((plugin) =>
        plugin.package.endsWith("scorecard-backend-module-filecheck"),
      ),
    );
  });
});
