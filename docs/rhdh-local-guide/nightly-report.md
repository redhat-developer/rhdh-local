# Nightly failure reports (Slack)

Every Install-managed repo posts a daily digest of its failing *scheduled*
GitHub Actions workflows to **#rhdh-team-install**.
Background: [RHIDP-18867](https://redhat.atlassian.net/browse/RHIDP-18867).

## What is reported
- One aggregated message per repo, daily at ~11:30 UTC, rolling up every
  failing nightly workflow.
- Only runs triggered by the `schedule` event count — PR checks and manual
  `workflow_dispatch` reruns never affect the report.
- Each workflow section lists the failed matrix legs with direct job links,
  a per-leg pass/fail history (last 7 runs), how long the workflow has been
  failing, and the tracking Jira issue when configured.

## Adding a new nightly workflow
Nothing to do. Any workflow with a `schedule` trigger is discovered
automatically once it has run once. To attach a Jira issue, add the workflow
file name to `workflows` in `.github/nightly-report.json`:

    "workflows": {
      "nightly.yaml": { "jira": "RHDHBUGS-1234" }
    }

To silence a scheduled workflow, add its file name to `ignoreWorkflows`.

## Adding a new repository
1. Copy `.github/workflows/nightly-report.yaml`, `.github/scripts/nightly-report.ts`,
   `.github/nightly-report.json` and `docs/rhdh-local-guide/nightly-report.md` from any repo that has them.
2. Add the `RHDH_NIGHTLY_WEBHOOK` repository secret (incoming webhook for
   #rhdh-team-install — ask the Slack app owner / CI Medic).
3. Map workflow file names to Jira issues in the JSON config.

## Testing and troubleshooting
- `workflow_dispatch` with `dry_run=true` prints the digest to the job log
  instead of posting it.
- Locally: `REPO=<owner/repo> GH_TOKEN=$(gh auth token) DRY_RUN=true \
  node .github/scripts/nightly-report.ts`
- The workflow must be on the default branch for the schedule to fire.
