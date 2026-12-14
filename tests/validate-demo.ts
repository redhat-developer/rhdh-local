#!/usr/bin/env node
/**
 * Run against a started demo: node tests/validate-demo.ts
 *
 * The loaded-plugins check alone cannot tell whether Guest can see the entity
 * or whether Scorecard calculated any metrics. RHDH_URL overrides the URL.
 */
import { setTimeout as sleep } from "node:timers/promises";

interface Metric {
  id: string;
  status: string;
  result?: { value?: unknown };
}

const url = process.env.RHDH_URL || "http://localhost:7007";
const entity = "component/default/rhdh-local-demo";
const attempts = 36;

async function getJson(path: string, token?: string): Promise<unknown> {
  const response = await fetch(`${url}/api/${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`GET ${path} returned ${response.status}`);
  return response.json();
}

/** Scorecard returns the Filecheck results as booleans or as 1 and 0. */
const isTrue = (value: unknown) => value === true || value === 1;
const isFalse = (value: unknown) => value === false || value === 0;

function filecheckReady(metrics: Metric[]): boolean {
  const value = (id: string) =>
    metrics.find((metric) => metric.id === id && metric.status === "success")?.result?.value;
  return (
    isTrue(value("filecheck.readme")) &&
    isTrue(value("filecheck.license")) &&
    isFalse(value("filecheck.codeowners"))
  );
}

const { backstageIdentity } = (await getJson("auth/guest/refresh")) as {
  backstageIdentity: { token: string };
};
const token = backstageIdentity.token;
let metrics: Metric[] = [];

// Catalog ingestion and Scorecard's first scheduled collection are asynchronous.
for (let attempt = 1; attempt <= attempts; attempt++) {
  try {
    const component = (await getJson(`catalog/entities/by-name/${entity}`, token)) as {
      metadata?: { name?: string };
    };
    const packages = (await getJson("extensions/packages?limit=1", token)) as { items?: unknown[] };
    metrics = (await getJson(`scorecard/metrics/catalog/${entity}`, token)) as Metric[];
    if (
      component.metadata?.name === "rhdh-local-demo" &&
      (packages.items?.length ?? 0) > 0 &&
      filecheckReady(metrics)
    ) {
      console.log(
        "Guest can read the demo component, Extensions catalog and all three Filecheck results.",
      );
      process.exit(0);
    }
  } catch (error) {
    console.log(error instanceof Error ? error.message : String(error));
  }
  console.log(`Waiting for demo catalog ingestion and Filecheck (${attempt}/${attempts})...`);
  await sleep(5_000);
}

console.error(
  "ERROR: Expected README.md and LICENSE to exist and .github/CODEOWNERS to be missing.",
);
console.error(
  JSON.stringify(
    metrics.map(({ id, status, result }) => ({ id, status, value: result?.value })),
    null,
    2,
  ),
);
process.exitCode = 1;
