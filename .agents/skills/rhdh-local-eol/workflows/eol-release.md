# EOL an rhdh-local release branch

Given a `release-*` branch, edit `redhat-developer/rhdh-local` on `dev`
and open a pull request as the signed-in user. This repository uses a
main/dev branching model: development work targets `dev`; maintainers
manage `main` via merges and cherry-picks.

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
the user who will push the branch, because only that identity can edit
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

## 2. Prepare a local review branch and dry-run

`${eol_branch}` below is the normalized branch name from the table above.
The skill works in the current checkout: start from a clean tree, then
create the review branch from the canonical remote's `dev`, so the pull
request always targets current history.

```bash
SKILL_DIR="${REPO}/.agents/skills/rhdh-local-eol"
test -z "$(git -C "${REPO}" status --porcelain --untracked-files=all)"
git -C "${REPO}" fetch "${CANONICAL_REMOTE}" dev
git -C "${REPO}" switch -c "chore/eol-${eol_branch}" "${CANONICAL_REMOTE}/dev"
```

Dry-run. The script verifies read-only, against the canonical remote, that
the branch exists and that the stream has shipped at least one `x.y.*`
release tag:

```bash
python3 "${SKILL_DIR}/scripts/eol_local.py" \
  --root "${REPO}" --remote "${CANONICAL_REMOTE}" --branch "${eol_branch}"
```

The script prints one JSON object on stdout and its log on stderr.
Consume the whole JSON object. It names `eol_branch`, `changed`, and
`files`. Dry-run performs no fetch, branch, write, commit, push, or
pull-request operation. Apply the stop rules to this run:

- Stop when the script exits non-zero and prints no JSON: report the
  error from the log (missing branch, no release tag, or another failure).
- Stop when `eol_branch` is empty or does not name the requested branch:
  the script output did not parse.
- Stop when `changed` is false: the matrices already omit that branch.
- Stop and ask the user when the log contains "would have an empty
  matrix": the script left the lightspeed matrix untouched because
  removing the branch would empty it. Finishing the EOL needs a manual
  decision about that workflow; do not run `--write` yet.

## 3. Apply the edits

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

The user's request to EOL this branch authorizes the local review branch,
those named file edits and cleanups after the dry run.

## 4. Build the fixed pull-request payload

Read `.github/PULL_REQUEST_TEMPLATE.md` from the current branch and fill
every section directly. Keep the template's sections in their order and
wording, keep any boilerplate it ships, and tick the acceptance-criteria
boxes this pull request satisfies, and tick the template's target-branch
box: the pull request targets `dev`. Write for the reviewer who asks why,
not how: state why `{eol_branch}` is being retired, from the reason the
user gave — for example that the stream left the support window — and
note that the branch itself is not deleted. Do not restate the
file-by-file changes; the diff already shows them. Do not invoke a prose
editor. Write the filled body to a unique temporary file.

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

## 5. Commit, push, and open the pull request

Commit and open the pull request without a separate approval gate. The
pull request edits workflow YAML and always needs a human review before
merge, and this skill never adds labels; that review is the safety
boundary.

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
this pull request edits workflow YAML and needs a human review. When the
push or `gh pr create` fails, report the local commit and leave the pull
request uncreated.

## 6. Report

Report the EOL branch, changed and removed paths, local commit SHA,
pull-request URL, and the outcome of every publication operation, plus
what the dead-reference cleanup found. When the push or the pull request
failed, state that nothing was pushed and no pull request was opened. The
EOL branch in the rhdh-local repository is not deleted by this skill.
