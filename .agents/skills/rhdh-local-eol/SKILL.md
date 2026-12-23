---
name: rhdh-local-eol
description: >-
  Marks a Red Hat Developer Hub local release branch end-of-life in
  redhat-developer/rhdh-local: excludes the branch from the nightly
  workflow's runtime branch discovery, removes it from the lightspeed
  config sync matrix, appends a Renovate enabled:false rule to the
  repository-root renovate.json, and opens one pull request against dev
  and one against main — main is the default branch whose scheduled
  workflows and Renovate config are the ones actually read, dev keeps
  future release branches and GA merges coherent.
  Use for "EOL release-1.10 in rhdh-local", "end of life release-1.10",
  "RHIDP-9776", or retiring a release-* branch from rhdh-local CI.
  Nightly discovery exclusion, lightspeed matrix, and Renovate only.
compatibility: "This rhdh-local repository; Python 3.9+; git; gh authenticated as the user who will push workflow YAML."
---

# RHDH local release-branch EOL

Retire one `release-*` branch of `redhat-developer/rhdh-local` from the
lightspeed config sync and Renovate by running this repository's
`.agents/skills/rhdh-local-eol/scripts/eol_local.py` on both a dev-based
and a main-based review branch, then opening a pull request against each
branch as the signed-in user. GitHub allows that identity to edit
`.github/workflows`; a GitHub App or bot PAT without the Workflows
permission cannot.

The nightly workflow discovers release branches at runtime (main, dev,
and the latest three); the skill adds the EOL branch to its exclusion
list so it stops being tested immediately, however recent it is.
GitHub runs scheduled workflows only from the default branch's workflow
file, and Renovate reads renovate.json only from the default branch, so
the `main` pull request is the one that takes effect; the `dev` pull
request keeps `dev` coherent so release branches cut from it inherit the
exclusion and the next release-tag merge into `main` stays
conflict-free. An EOL that finds nothing else to change on a leg is a
valid outcome: some branches are only reachable through Renovate, whose
PRs against a dead branch are what this skill stops.

This skill does not fire on a tag push. A maintainer invokes it with the
EOL branch (`release-1.10`, `1.10`, or `1.10.5` — all name the same
branch). It makes no assumption about release cadence or how many
streams are supported in parallel; it ends the life of exactly the branch
it is given, after checking that the branch exists on the canonical
remote and that the stream has shipped at least one `x.y.*` release tag.

## Route

Load `workflows/eol-release.md` and follow it end to end. Execute
`scripts/eol_local.py` from `.agents/skills/rhdh-local-eol` in this
repository, twice: once on a review branch based on `dev`, once on a
review branch based on `main` (the workflow copies the script out of
the tree first, so the main leg runs the same script version even when
`main` carries an older copy of the skill).
That script normalizes the branch name, validates it against
the canonical remote, and edits the nightly discovery exclusion, the
lightspeed matrix, and the Renovate configuration; it never commits,
pushes, or opens a pull request.

## Boundaries

- The nightly workflow's dynamic branch discovery is edited only through
  its `eolBranches` exclusion list; the discovery logic itself is never
  restructured.
- The `main` pull request is a deliberate exception to the repository's
  "do not target main directly" rule: the EOL only takes effect there,
  because `main` is the default branch. The `branch-target-check`
  workflow posts a warning comment on it; that warning is expected and
  ignored.
- Do not mint a GitHub App token, and do not set `GH_TOKEN` or
  `GITHUB_TOKEN` to `RHDH_BOT_TOKEN` or an App installation token. Do not
  add `lgtm` or `approved` labels.

## Write boundary

Dry-run, the local review branches, and `--write` file edits stay in the
user's checkout. The user's request to EOL a named branch authorizes the
local edits and the publication: commit, then push the topic branches
and open the two pull requests with `git` and `gh` without a separate
approval gate. Both pull requests always need a human review before
merge, and this skill never adds `lgtm` or `approved` labels. Each
pull-request body fills the repository's
`.github/PULL_REQUEST_TEMPLATE.md` directly and describes why the branch
is retired, not the file-by-file changes; do not invoke a prose editor.

## Completion

Name the EOL branch, every path `eol_local.py` updated or removed on
each leg (or that nothing changed), which dead `release-*` references
the cleanup found and what became of them, the local branches and
commits, the pull-request URLs from both `gh pr create` calls, and the
outcome or skipped state of every publication operation.
Report explicitly when nothing was pushed, and when either leg was
skipped because its side already had the change. The branch itself is
not deleted.
