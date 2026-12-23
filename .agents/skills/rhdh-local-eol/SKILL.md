---
name: rhdh-local-eol
description: >-
  Marks a Red Hat Developer Hub local release branch end-of-life in
  redhat-developer/rhdh-local: excludes the branch from the nightly
  workflow's runtime branch discovery, removes it from the lightspeed
  config sync matrix, appends a Renovate enabled:false rule to the
  repository-root renovate.json, and opens a pull request against dev.
  Use for "EOL release-1.10 in rhdh-local", "end of life release-1.10",
  "RHIDP-9776", or retiring a release-* branch from rhdh-local CI.
  Nightly discovery exclusion, lightspeed matrix, and Renovate only.
compatibility: "This rhdh-local repository; Python 3.9+; git; gh authenticated as the user who will push workflow YAML."
---

# RHDH local release-branch EOL

Retire one `release-*` branch of `redhat-developer/rhdh-local` from the
lightspeed config sync and Renovate by running this repository's
`.agents/skills/rhdh-local-eol/scripts/eol_local.py`, then opening a pull
request as the signed-in user. GitHub allows that identity to edit
`.github/workflows`; a GitHub App or bot PAT without the Workflows
permission cannot.

The nightly workflow discovers release branches at runtime (main, dev,
and the latest three); the skill adds the EOL branch to its exclusion
list so it stops being tested immediately, however recent it is. An EOL
that finds nothing else to change is a valid outcome: some branches are
only reachable through Renovate, whose PRs against a dead branch are
what this skill stops.

This skill does not fire on a tag push. A maintainer invokes it with the
EOL branch (`release-1.10`, `1.10`, or `1.10.5` — all name the same
branch). It makes no assumption about release cadence or how many
streams are supported in parallel; it ends the life of exactly the branch
it is given, after checking that the branch exists on the canonical
remote and that the stream has shipped at least one `x.y.*` release tag.

## Route

Load `workflows/eol-release.md` and follow it end to end. Execute
`scripts/eol_local.py` from `.agents/skills/rhdh-local-eol` in this
repository. That script normalizes the branch name, validates it against
the canonical remote, and edits the nightly discovery exclusion, the lightspeed
matrix, and the Renovate configuration; it never commits, pushes, or opens a pull request.

## Boundaries

- The nightly workflow's dynamic branch discovery is edited only through
  its `eolBranches` exclusion list; the discovery logic itself is never
  restructured.
- Do not mint a GitHub App token, and do not set `GH_TOKEN` or
  `GITHUB_TOKEN` to `RHDH_BOT_TOKEN` or an App installation token. Do not
  add `lgtm` or `approved` labels.

## Write boundary

Dry-run, the local review branch, and `--write` file edits stay in the
user's checkout. The user's request to EOL a named branch authorizes the
local edits and the publication: commit, then push the topic branch and
open the pull request with `git` and `gh` without a separate approval
gate. The pull request always needs a human review before merge, and this
skill never adds `lgtm` or `approved` labels. The pull request body fills
the repository's `.github/PULL_REQUEST_TEMPLATE.md` directly and describes
why the branch is retired, not the file-by-file changes; do not invoke a
prose editor.

## Completion

Name the EOL branch, every path `eol_local.py` updated or removed (or
that nothing changed), which dead `release-*` references the cleanup
found and what became of them, the local branch and commit, the
pull-request URL from `gh pr create`, and the outcome or skipped state of
every publication operation.
Report explicitly when nothing was pushed. The branch itself is not deleted.
