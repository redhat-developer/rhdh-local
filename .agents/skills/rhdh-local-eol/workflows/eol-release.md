# EOL an rhdh-local release branch

Given a `release-*` branch, edit `redhat-developer/rhdh-local` on `dev`
and on `main`, and open one pull request against each. This repository
uses a main/dev branching model: development work targets `dev`;
maintainers manage `main` via merges and cherry-picks. The EOL change
is an exception that must land on both branches, for different reasons:

- `main` is the repository's default branch. GitHub runs scheduled
  workflows only from the default branch's workflow file, and Renovate
  reads `renovate.json` only from the default branch. The `main` pull
  request is therefore the only one with effect: until it merges, the
  nightly workflow keeps testing the branch and Renovate keeps
  updating it.
- `dev` is the propagation vehicle. Release branches are cut from
  `dev`, and their tags are merged into `main` at GA; keeping the
  exclusion on `dev` means future release branches inherit it and the
  next release-tag merge into `main` does not resurrect the old branch
  filter. The `dev` pull request keeps the repository coherent but
  retires nothing by itself.

Create the `dev` pull request first; the `main` pull request body
references its URL. Both always need a human review before merge, and
merge order does not matter — but the EOL only takes effect when the
`main` pull request merges. The `branch-target-check` workflow posts a
warning comment on any pull request targeting `main`; that is expected
for this maintainer-run flow and can be ignored. If the `dev` pull
request changes during review, apply the same change to the `main`
pull request before it merges.

## 1. Resolve the checkout and preflight

This skill lives in the rhdh-local repository. Use the git root of the
current working tree.

```bash
command -v git >/dev/null || { echo "git is required" >&2; exit 1; }
command -v python3 >/dev/null || { echo "python3 is required" >&2; exit 1; }
command -v gh >/dev/null || { echo "gh is required" >&2; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "gh must be authenticated as the pushing user" >&2; exit 1; }
REPO="$(git rev-parse --show-toplevel)"
test -f "${REPO}/.agents/skills/rhdh-local-eol/scripts/eol_local.py"
CANONICAL_REMOTE="${CANONICAL_REMOTE:-}"
if [[ -z "${CANONICAL_REMOTE}" ]]; then
  for remote in $(git -C "${REPO}" remote); do
    case "$(git -C "${REPO}" remote get-url "${remote}")" in
      *redhat-developer/rhdh-local*) CANONICAL_REMOTE="${remote}"; break ;;
    esac
  done
fi
[[ -n "${CANONICAL_REMOTE}" ]] || { echo "no remote points at redhat-developer/rhdh-local; set CANONICAL_REMOTE to override" >&2; exit 1; }
git -C "${REPO}" remote get-url "${CANONICAL_REMOTE}" >/dev/null 2>&1 || { echo "CANONICAL_REMOTE is not a remote: ${CANONICAL_REMOTE}" >&2; exit 1; }
case "$(git -C "${REPO}" remote get-url origin)" in
  *x-access-token*) echo "origin carries an App token" >&2; exit 1 ;;
esac
```

Stop when `git` or `python3` is missing, no remote points at
`redhat-developer/rhdh-local`, or `origin` contains `x-access-token`.
`origin` may be the canonical repository or a fork of it; push must use
the user's SSH remote or a user credential that can edit workflow files.
Do not rewrite `origin` to an App token URL or `RHDH_BOT_TOKEN`. Set
`CANONICAL_REMOTE` before the preflight to override the discovery, for
example when a mirror's URL does not match; the value must name an
existing remote.

Python 3.9+, `git`, and `gh` are required. `gh` must be authenticated as
the user who will push the branches, because only that identity can edit
workflow files.

Accept any spelling and normalize it:

| User said | Script flag |
|---|---|
| `release-1.10`, `1.10`, or `1.10.5` | `--branch release-1.10` |

Asking to EOL `x.y.z` is the same as asking to EOL `x.y`: every z-stream
tag belongs to the same `release-x.y` branch, so the z suffix is ignored.

The skill makes no assumption about release cadence or how many streams
are supported in parallel: it ends the life of exactly the branch it is
given, whenever the maintainer asks.

`${eol_branch}` below is the normalized branch name from the table
above. Each leg starts from a clean tree and creates its review branch
from the canonical remote, so both pull requests always target current
history.

## 2. Dev leg: prepare a local review branch and dry-run

```bash
SKILL_DIR="${REPO}/.agents/skills/rhdh-local-eol"
test -z "$(git -C "${REPO}" status --porcelain --untracked-files=all)"
git -C "${REPO}" fetch "${CANONICAL_REMOTE}" dev
git -C "${REPO}" switch -c "chore/eol-${eol_branch}" "${CANONICAL_REMOTE}/dev"
```

Dry-run. The script verifies read-only, against the canonical remote,
that the branch exists and that the stream has shipped at least one
`x.y.*` release tag:

```bash
python3 "${SKILL_DIR}/scripts/eol_local.py" \
  --root "${REPO}" --remote "${CANONICAL_REMOTE}" --branch "${eol_branch}"
```

The script prints one JSON object on stdout and its log on stderr.
Consume the whole JSON object. It names `eol_branch`, `changed`, and
`files`. Dry-run performs no fetch, branch, write, commit, push, or
pull-request operation. Apply the stop rules to this run:

- Stop entirely when the script exits non-zero and prints no JSON:
  report the error from the log (missing branch, no release tag, or
  another failure).
- Stop when `eol_branch` is empty or does not name the requested
  branch: the script output did not parse.
- Stop and ask the user when the log contains "would have an empty
  matrix": the script left the lightspeed matrix untouched because
  removing the branch would empty it. Finishing the EOL needs a manual
  decision about that workflow; do not run `--write` yet.
- When `changed` is false, the `dev` side already has the change: skip
  the dev pull request, say so in the report, and still run the main
  leg — the change may be missing there even though `dev` has it.

## 3. Dev leg: apply the edits

```bash
python3 "${SKILL_DIR}/scripts/eol_local.py" \
  --root "${REPO}" --remote "${CANONICAL_REMOTE}" --branch "${eol_branch}" --write
git -C "${REPO}" diff --check
git -C "${REPO}" diff -- .github renovate.json
```

`--write` edits only `.github/workflows/nightly.yaml` (the discovery
exclusion list), `.github/workflows/sync-lightspeed-configs.yaml`, and
the repository-root `renovate.json`, and never stages, commits, fetches,
pushes, or calls `gh`. Show the JSON and the diff before any publication
plan.

The nightly workflow's discover-branches job keeps the latest three
release branches; `--write` adds the EOL branch to the job's
`eolBranches` exclusion list so it stops being tested immediately,
however recent it is.

After the `--write` run, search the workflow files for references to the
EOL branch that are now dead, and clean up conditionals that can no
longer match:

```bash
grep -rn "${eol_branch}" .github/ renovate.json --include="*.yaml" --include="*.yml" --include="*.json"
```

Report what was found and what was cleaned.

The user's request to EOL this branch authorizes the local review
branches and those named file edits and cleanups after each dry run.

## 4. Dev leg: build the pull-request payload

Read `.github/PULL_REQUEST_TEMPLATE.md` from the current branch and fill
every section directly. Keep the template's sections in their order and
wording, keep any boilerplate it ships, and tick the acceptance-criteria
boxes this pull request satisfies, and tick the template's target-branch
box: the pull request targets `dev`. Write for the reviewer who asks why,
not how: state why `{eol_branch}` is being retired, from the reason the
user gave — for example that the stream left the support window — and
note that the branch itself is not deleted. Mention that a companion
pull request against `main` carries the effective change, because
scheduled workflows and Renovate only read the default branch. Do not
restate the file-by-file changes; the diff already shows them. Do not
invoke a prose editor. Write the filled body to a unique temporary file.

Put the Jira key from the conversation, for example `RHIDP-9776`, in the
template's issues section; write `None.` when no key exists. Do not
invent one.

Title:

```text
chore(ci): end of life {eol_branch}
```

Resolve attribution from what is known and stop there. Write the tool that
actually ran, for example `paseo (pi + DeepSeek V4.1 Flash (EnMaaS),
thinking: off)`, dropping every part you cannot confirm. Put an
`Assisted-By:` trailer with that payload on the commit, and append the
same line after the template sections in the body.

## 5. Dev leg: commit, push, and open the pull request

Commit the paths in the JSON `files` list, cleanups included: `git add --
<paths>`, then `git commit` with the title as the subject and the
`Assisted-By:` trailer. Verify with `git show --stat --oneline HEAD`.

```bash
git -C "${REPO}" push -u origin "chore/eol-${eol_branch}"
gh pr create --repo redhat-developer/rhdh-local \
  --base dev --head "chore/eol-${eol_branch}" \
  --title "chore(ci): end of life ${eol_branch}" \
  --body-file <temp>
```

In a fork checkout the push lands on `origin` (the fork); pass
`--head "<owner>:chore/eol-${eol_branch}"` to `gh pr create`, with the
owner taken from the `origin` URL.

Report the pull-request URL `gh pr create` prints. Do not pass `--label`:
pull requests that edit workflow YAML need a human review.

## 6. Main leg: prepare a local review branch and dry-run

This skill reaches `main` only via cherry-pick, so a `main`-based
branch may carry an older copy of it than the checkout you are
leaving. Copy the script out of the tree before switching so both legs
run the same script version, then create the review branch from the
canonical remote's `main`:

```bash
EOL_SCRIPT="$(mktemp)"
cp "${SKILL_DIR}/scripts/eol_local.py" "${EOL_SCRIPT}"
test -z "$(git -C "${REPO}" status --porcelain --untracked-files=all)"
git -C "${REPO}" fetch "${CANONICAL_REMOTE}" main
git -C "${REPO}" switch -c "chore/eol-${eol_branch}-main" "${CANONICAL_REMOTE}/main"
python3 "${EOL_SCRIPT}" \
  --root "${REPO}" --remote "${CANONICAL_REMOTE}" --branch "${eol_branch}"
```

`main`'s files are structurally richer than `dev`'s; the script handles
both shapes by design:

- `renovate.json` on `main` already has a `packageRules` array, so the
  script appends the EOL rule to the end of the existing array (the last
  matching rule wins in Renovate, so `enabled: false` overrides anything
  earlier for that branch) instead of creating the key.
- `nightly.yaml` on `main` may already carry an `eolBranches` list from
  an earlier EOL; the script appends the new branch to it.

Apply the same stop rules as the dev leg, with one difference: when
`changed` is false here, `main` already retired the branch — skip the
main pull request and say so in the report.

## 7. Main leg: apply the edits

```bash
python3 "${EOL_SCRIPT}" \
  --root "${REPO}" --remote "${CANONICAL_REMOTE}" --branch "${eol_branch}" --write
git -C "${REPO}" diff --check
git -C "${REPO}" diff -- .github renovate.json
grep -rn "${eol_branch}" .github/ renovate.json --include="*.yaml" --include="*.yml" --include="*.json"
```

Report what the dead-reference search found and what was cleaned.

## 8. Main leg: build the pull-request payload

Read `.github/PULL_REQUEST_TEMPLATE.md` from the current branch (the
`main` copy) and fill every section directly, following the same rules
as the dev leg. The Description states why `{eol_branch}` is being
retired, references the dev pull-request URL as the reviewed source of
the change, and explains that `main` is the default branch whose
scheduled workflows and Renovate configuration are the ones actually
read, so this pull request is what makes the EOL effective. Note that
the branch itself is not deleted.

Put the Jira key from the conversation in the issues section, same rules
as the dev leg; write `None.` when no key exists. Do not invent one.

Title (the `[main]` prefix follows the repository's convention for
main-side commits):

```text
[main] chore(ci): end of life {eol_branch}
```

Use the same `Assisted-By:` trailer as the dev leg.

## 9. Main leg: commit, push, and open the pull request

Commit the paths in the JSON `files` list, cleanups included, with the
`[main]`-prefixed title as the subject and the `Assisted-By:` trailer.
Verify with `git show --stat --oneline HEAD`.

```bash
git -C "${REPO}" push -u origin "chore/eol-${eol_branch}-main"
gh pr create --repo redhat-developer/rhdh-local \
  --base main --head "chore/eol-${eol_branch}-main" \
  --title "[main] chore(ci): end of life ${eol_branch}" \
  --body-file <temp>
```

In a fork checkout pass `--head "<owner>:chore/eol-${eol_branch}-main"`,
with the owner taken from the `origin` URL.

Report the pull-request URL `gh pr create` prints. Do not pass `--label`.
The `branch-target-check` workflow will post a warning comment because
the pull request targets `main`; that is expected and can be ignored.

## 10. Report

Report the EOL branch, changed and removed paths per leg, both local
commits, both pull-request URLs, and the outcome of every publication
operation, plus what the dead-reference cleanup found. When a leg was
skipped (its side already had the change) or a push or pull-request
creation failed, state that explicitly, including when nothing was
pushed at all. The EOL branch in the rhdh-local repository is not
deleted by this skill.
