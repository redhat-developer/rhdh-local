#!/usr/bin/env node
/**
 * nightly-report.ts — daily digest of *scheduled* (nightly) workflows for one
 * repo to Slack. Implements RHIDP-18867. Language: TypeScript per ADR 008.
 *
 * Environment: REPO, GH_TOKEN, SLACK_WEBHOOK_URL, CONFIG?, DRY_RUN?
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

const JIRA_BASE = 'https://redhat.atlassian.net/browse';
const STREAK_CAP = 100;
const HISTORY = 7;

type Conclusion = string | null | undefined;

interface ReportConfig {
  ignoreWorkflows?: string[];
  workflows?: Record<string, { jira?: string }>;
}

interface Workflow {
  id: number;
  path: string;
  name: string;
  state: string;
}

interface WorkflowRun {
  id: number;
  run_number: number;
  html_url: string;
  created_at: string;
  status: string;
  conclusion: Conclusion;
}

interface Job {
  name: string;
  html_url: string;
  conclusion: Conclusion;
}

interface SlackBlock {
  type: string;
  text?: { type: string; text: string };
  elements?: Array<{ type: string; text: string }>;
}

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`Error: ${name} must be set`);
    process.exit(1);
  }
  return v;
}

function isDryRun(): boolean {
  return process.env.DRY_RUN === 'true';
}

function loadConfig(path: string): ReportConfig {
  if (!existsSync(path)) {
    console.error(`Error: config file not found: ${path}`);
    process.exit(1);
  }
  return JSON.parse(readFileSync(path, 'utf8')) as ReportConfig;
}

/**
 * Absolute path to the gh CLI. Avoids PATH lookup (Sonar typescript:S4036).
 * Resolved lazily so importing this module (tests) does not require gh.
 * Override with GH_PATH for non-standard installs.
 */
function resolveGh(): string {
  const override = process.env.GH_PATH;
  if (override) {
    if (existsSync(override)) return override;
    throw new Error(`GH_PATH is set but not found: ${override}`);
  }
  for (const candidate of [
    '/usr/bin/gh',
    '/usr/local/bin/gh',
    '/opt/homebrew/bin/gh',
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    'gh CLI not found at /usr/bin/gh, /usr/local/bin/gh, or /opt/homebrew/bin/gh; set GH_PATH to its absolute path',
  );
}

let ghBin: string | undefined;

function gh(): string {
  try {
    return (ghBin ??= resolveGh());
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  }
}

/** Run `gh api …` and return parsed JSON. Exits on failure (like set -e). */
function ghApi<T>(args: string[], jq?: string): T {
  const cmd = ['api', ...args];
  if (jq) cmd.push('--jq', jq);
  const r = spawnSync(gh(), cmd, {
    encoding: 'utf8',
    env: process.env,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (r.status !== 0) {
    console.error(r.stderr || r.stdout || `gh ${cmd.join(' ')} failed`);
    process.exit(1);
  }
  const out = (r.stdout || '').trim();
  if (!out) return [] as T;
  return JSON.parse(out) as T;
}

/** Paginated list: gh --paginate with a jq that emits one JSON value per line. */
function ghApiLines<T>(path: string, jq: string): T[] {
  const r = spawnSync(gh(), ['api', '--paginate', path, '--jq', jq], {
    encoding: 'utf8',
    env: process.env,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (r.status !== 0) {
    console.error(r.stderr || r.stdout || `gh api --paginate ${path} failed`);
    process.exit(1);
  }
  return (r.stdout || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}

function isRed(conclusion: Conclusion): boolean {
  return (
    conclusion === 'failure' ||
    conclusion === 'timed_out' ||
    conclusion === 'startup_failure'
  );
}

function icon(conclusion: Conclusion): string {
  if (conclusion === 'success') return '🟢';
  if (isRed(conclusion)) return '🔴';
  if (conclusion == null || conclusion === '' || conclusion === 'cancelled') {
    return '⬜';
  }
  return '⚪';
}

function escMrkdwn(s: string): string {
  // Order matters: & first, then < and >, or we double-escape.
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function fmtDateUTC(iso: string): string {
  const d = new Date(iso);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function fmtDateTimeUTC(iso: string): string {
  const d = new Date(iso);
  const date = fmtDateUTC(iso);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${date} ${hh}:${mm} UTC`;
}

/** Newest-first runs → consecutive red streak + oldest-red created_at. */
export function computeStreak(runs: WorkflowRun[]): { n: number; since: string | null } {
  let n = 0;
  let since: string | null = null;
  for (const r of runs) {
    if (r.status !== 'completed' || r.conclusion === 'cancelled') continue;
    if (isRed(r.conclusion)) {
      n += 1;
      since = r.created_at;
      continue;
    }
    break;
  }
  return { n, since };
}

export function buildWorkflowBlocks(opts: {
  name: string;
  since: string;
  streak: string;
  runUrl: string;
  runNo: string;
  runDate: string;
  jira: string;
  runsJobs: Job[][];
}): SlackBlock[] {
  const latest = opts.runsJobs[0] ?? [];
  const failed = latest.filter((j) => isRed(j.conclusion));

  let legs: string[];
  if (failed.length === 0) {
    legs = [`• _failed before any job ran — see the <${opts.runUrl}|run>._`];
  } else {
    legs = failed.slice(0, 10).map((leg) => {
      const hist = opts.runsJobs
        .map((jobs) => {
          const match = jobs.find((j) => j.name === leg.name);
          return icon(match?.conclusion);
        })
        .join('');
      return `• <${leg.html_url}|${escMrkdwn(leg.name)}>  ${hist}`;
    });
    if (failed.length > 10) {
      legs.push(
        `• … and ${failed.length - 10} more legs — see the <${opts.runUrl}|run>.`,
      );
    }
  }

  const blocks: SlackBlock[] = [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text:
          `*${escMrkdwn(opts.name)}* — failing since *${opts.since}* (*${opts.streak}* runs), ` +
          `latest <${opts.runUrl}|#${opts.runNo}> ${opts.runDate}\n` +
          legs.join('\n'),
      },
    },
  ];

  if (opts.jira) {
    blocks.push({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `📇 Tracking <${JIRA_BASE}/${opts.jira}|${opts.jira}>`,
        },
      ],
    });
  }
  blocks.push({ type: 'divider' });
  return blocks;
}

export function buildDigestPayload(
  repoName: string,
  today: string,
  sections: SlackBlock[],
  failing: number,
): { text: string; blocks: SlackBlock[] } {
  if (failing === 0) {
    return {
      text: `🟢 ${repoName}: all nightlies green — ${today}`,
      blocks: [
        {
          type: 'header',
          text: {
            type: 'plain_text',
            text: `🟢 ${repoName} — all nightlies green (${today})`,
          },
        },
        {
          type: 'context',
          elements: [{ type: 'mrkdwn', text: 'reported by nightly-report' }],
        },
      ],
    };
  }
  return {
    text: `🔴 ${repoName}: ${failing} nightly workflow(s) failing — ${today}`,
    blocks: [
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: `🔴 ${repoName} — nightly failures (${today})`,
        },
      },
      ...sections,
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text:
              'history: newest → oldest · 🟢 pass 🔴 fail ⬜ no-run · reported by nightly-report',
          },
        ],
      },
    ],
  };
}

async function postToSlack(webhook: string, payload: unknown): Promise<void> {
  // Intentionally do not log response bodies / exception text: Sonar
  // tssecurity:S5145 (log injection). Status alone is enough for retries.
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) return;
    } catch {
      // retry
    }
    if (attempt === 3) {
      console.error('Error: Failed to post to Slack after 3 attempts');
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, attempt * 5000));
  }
}

async function main(): Promise<void> {
  const repo = requireEnv('REPO');
  const configPath = process.env.CONFIG || '.github/nightly-report.json';
  const dryRun = isDryRun();
  const webhook = process.env.SLACK_WEBHOOK_URL || '';

  if (!dryRun && !webhook) {
    console.error('Error: SLACK_WEBHOOK_URL must be set unless DRY_RUN is true');
    process.exit(1);
  }

  const config = loadConfig(configPath);
  const ignore = new Set(config.ignoreWorkflows ?? []);
  const repoName = repo.includes('/') ? repo.slice(repo.indexOf('/') + 1) : repo;
  const sections: SlackBlock[] = [];
  let failing = 0;

  const workflows = ghApiLines<Workflow>(
    `repos/${repo}/actions/workflows`,
    '.workflows[]? | select(.state == "active") | {id, path, name, state}',
  );

  for (const wf of workflows) {
    const wffile = basename(wf.path);
    // Never report on this reporter itself (also listed in ignoreWorkflows).
    if (wffile === 'nightly-report.yaml' || ignore.has(wffile)) {
      console.log(
        wffile === 'nightly-report.yaml'
          ? `Skipping ${wffile} (report workflow)`
          : `Skipping ${wffile} (listed in ignoreWorkflows)`,
      );
      continue;
    }

    const runsPayload = ghApi<{ total_count: number; workflow_runs: WorkflowRun[] }>([
      `repos/${repo}/actions/workflows/${wf.id}/runs?event=schedule&per_page=${STREAK_CAP}`,
    ]);
    if (runsPayload.total_count === 0) continue;

    const runs = [...runsPayload.workflow_runs].sort(
      (a, b) => b.run_number - a.run_number,
    );
    const { n: streak, since } = computeStreak(runs);
    if (streak === 0 || !since) continue;

    const streakDisp = streak >= runs.length ? `${streak}+` : String(streak);
    const sinceFmt = fmtDateUTC(since);

    const histRuns = runs
      .filter((r) => r.status === 'completed' && r.conclusion !== 'cancelled')
      .slice(0, HISTORY);
    const latest = histRuns[0];
    if (!latest) continue;

    const runsJobs: Job[][] = [];
    for (const hr of histRuns) {
      const jobs = ghApiLines<Job>(
        `repos/${repo}/actions/runs/${hr.id}/jobs?per_page=100`,
        '.jobs[]? | {name, html_url, conclusion}',
      );
      // --paginate may duplicate across pages as separate lines; already flat.
      runsJobs.push(jobs);
    }

    const jira = config.workflows?.[wffile]?.jira ?? '';
    const blocks = buildWorkflowBlocks({
      name: wf.name,
      since: sinceFmt,
      streak: streakDisp,
      runUrl: latest.html_url,
      runNo: String(latest.run_number),
      runDate: fmtDateTimeUTC(latest.created_at),
      jira,
      runsJobs,
    });
    sections.push(...blocks);
    failing += 1;
    console.log(`Collected ${wffile} (${wf.name}): streak=${streakDisp}`);
  }

  const today = fmtDateUTC(new Date().toISOString());
  const payload = buildDigestPayload(repoName, today, sections, failing);

  if (dryRun) {
    console.log(`--- DRY RUN — would post this digest for ${repo} ---`);
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  await postToSlack(webhook, payload);
  if (failing === 0) {
    console.log(`Posted all-green digest for ${repo}.`);
  } else {
    console.log(`Posted digest for ${repo} (${failing} workflow(s)).`);
  }
}

// Only run when executed directly (not when imported by tests).
const isMain =
  process.argv[1] != null &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}