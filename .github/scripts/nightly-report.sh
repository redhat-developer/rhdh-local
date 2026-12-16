#!/usr/bin/env bash
#
# nightly-report.sh — post a daily digest of *scheduled* (nightly) workflows
# for one repo to Slack (failure details, or a short all-green ping).
# One aggregated message per repo; per-leg pass/fail history for failing legs.
#
# Environment:
#   REPO                owner/repo to report on
#   GH_TOKEN            token with actions:read on REPO (Actions: github.token)
#   SLACK_WEBHOOK_URL   incoming-webhook URL of the target channel
#   CONFIG              optional, defaults to .github/nightly-report.json
#   DRY_RUN             "true" = print the payload to stdout instead of posting
set -euo pipefail

REPO="${REPO:?REPO must be set (owner/repo)}"
CONFIG="${CONFIG:-.github/nightly-report.json}"
DRY_RUN="${DRY_RUN:-false}"
JIRA_BASE="https://redhat.atlassian.net/browse"
STREAK_CAP=100  # max scheduled runs scanned for the "failing since" streak
HISTORY=7       # runs shown in the per-leg history

[[ -f "$CONFIG" ]] || { echo "Error: config file not found: ${CONFIG}" >&2; exit 1; }
if [[ "$DRY_RUN" != "true" && -z "${SLACK_WEBHOOK_URL:-}" ]]; then
  echo "Error: SLACK_WEBHOOK_URL must be set unless DRY_RUN is true" >&2
  exit 1
fi

REPO_NAME="${REPO#*/}"
sections=$(mktemp)        # one Slack block JSON object per line
workflows=$(mktemp)        # one workflow JSON object per line
trap 'rm -f "$sections" "$workflows" || true' EXIT
failing=0

# POST with 3 attempts: one flake should not fail the whole report.
# The URL is never written to the log.
post_to_slack() {
  local payload="$1" attempt
  for attempt in 1 2 3; do
    if curl -sS -f -X POST -H 'Content-type: application/json' \
         --data "$payload" "$SLACK_WEBHOOK_URL" >/dev/null 2>&1; then
      return 0
    fi
    if [[ "$attempt" == 3 ]]; then
      echo "Error: Failed to post to Slack after 3 attempts" >&2
      return 1
    fi
    sleep $((attempt * 5))
  done
}

# ---------------------------------------------------------------------------
# 1. Discover every ACTIVE workflow in the repo.
#    Any workflow with a `schedule` trigger that
#    has actually run is in scope automatically.
#    Capture to a file first so a failed gh api call aborts (no false-green).
# ---------------------------------------------------------------------------
if ! gh api --paginate "repos/$REPO/actions/workflows" \
     --jq '.workflows[]? | select(.state == "active") | @json' \
     >"$workflows"; then
  echo "Error: failed to list workflows for $REPO" >&2
  exit 1
fi

while IFS= read -r wf; do
  [[ -n "$wf" ]] || continue
  wfid=$(jq -r '.id' <<<"$wf")
  wfpath=$(jq -r '.path' <<<"$wf")  # .github/workflows/nightly.yaml
  wfname=$(jq -r '.name' <<<"$wf")  # "Nightly Checks"
  wffile=$(basename "$wfpath")      # config key

  # Team opt-out list
  if jq -e --arg f "$wffile" '(.ignoreWorkflows // []) | index($f) != null' \
       "$CONFIG" >/dev/null; then
    echo "Skipping $wffile (listed in ignoreWorkflows)"
    continue
  fi

  # -------------------------------------------------------------------------
  # 2. Keep only workflows that have schedule-triggered runs (= nightlies).
  #    More robust than parsing each workflow file for `on: schedule`.
  # -------------------------------------------------------------------------
  if ! runs_json=$(gh api "repos/$REPO/actions/workflows/$wfid/runs?event=schedule&per_page=$STREAK_CAP"); then
    echo "Error: failed to list schedule runs for $wffile ($REPO)" >&2
    exit 1
  fi
  [[ "$(jq -r '.total_count' <<<"$runs_json")" -gt 0 ]] || continue
  runs=$(jq '[.workflow_runs[]] | sort_by(.run_number) | reverse' <<<"$runs_json")

  # -------------------------------------------------------------------------
  # 3. Consecutive-failure streak
  #    newest first; in-progress and cancelled runs skipped;
  #    streak ends at the first completed run that is NOT red;
  #    `since` = created_at of the OLDEST red run in the streak.
  #    Red = failure | timed_out | startup_failure.
  # -------------------------------------------------------------------------
  read -r streak since <<<"$(jq -r '
    reduce .[] as $r ({n:0, since:null, stopped:false};
      if .stopped
        or ($r.status != "completed")
        or ($r.conclusion == "cancelled") then .
      elif ($r.conclusion == "failure"
            or $r.conclusion == "timed_out"
            or $r.conclusion == "startup_failure")
      then {n:(.n+1), since:$r.created_at, stopped:false}
      else {n:.n, since:.since, stopped:true}
      end)
    | "\(.n) \(.since // "-")"' <<<"$runs")"

  [[ "$streak" -gt 0 ]] || continue   # green — contribute nothing to the failure digest

  total=$(jq 'length' <<<"$runs")
  streak_disp="$streak"
  [[ "$streak" -ge "$total" ]] && streak_disp="${streak}+"   # red the whole window = "at least"
  since_fmt=$(date -u -d "$since" '+%Y-%m-%d')

  # -------------------------------------------------------------------------
  # 4. Pull jobs for the last HISTORY completed runs (newest first) so we can
  #    build a per-leg pass/fail trend.
  # -------------------------------------------------------------------------
  hist_runs=$(jq --argjson n "$HISTORY" \
    '[.[] | select(.status == "completed" and .conclusion != "cancelled")][:$n]' \
    <<<"$runs")
  latest=$(jq '.[0]' <<<"$hist_runs")
  run_no=$(jq -r '.run_number' <<<"$latest")
  run_url=$(jq -r '.html_url' <<<"$latest")
  run_date=$(date -u -d "$(jq -r '.created_at' <<<"$latest")" '+%Y-%m-%d %H:%M UTC')

  declare -a per_run=()
  while IFS= read -r hr; do
    hrid=$(jq -r '.id' <<<"$hr")
    per_run+=("$(gh api --paginate "repos/$REPO/actions/runs/$hrid/jobs?per_page=100" \
                   --jq '.jobs[]?' | jq -s '.')")
  done < <(jq -c '.[]' <<<"$hist_runs")
  runs_jobs=$(printf '%s\n' "${per_run[@]}" | jq -s '.')   # [ [jobs run0(newest)], [jobs run1], … ]

  # -------------------------------------------------------------------------
  # 5. Build this workflow's Slack block(s): one section listing each leg that
  #    failed in the latest run, with its 🟢🔴 history across the HISTORY runs,
  #    plus an optional Jira "Tracking" context line. Escaping order matters:
  #    & first, then < and >, or we double-escape the "&" inside "&lt;".
  # -------------------------------------------------------------------------
  # Pass jobs JSON on stdin (not --argjson): a full job history can exceed ARG_MAX.
  section_blocks=$(jq -c \
    --arg name "$wfname" --arg since "$since_fmt" --arg streak "$streak_disp" \
    --arg run_url "$run_url" --arg run_no "$run_no" --arg run_date "$run_date" \
    --arg jira "$(jq -r --arg f "$wffile" '.workflows[$f].jira // empty' "$CONFIG")" \
    --arg jira_base "$JIRA_BASE" '
    def esc: gsub("&";"&amp;") | gsub("<";"&lt;") | gsub(">";"&gt;");
    def ic:  if   . == "success" then "🟢"
             elif (. == "failure" or . == "timed_out" or . == "startup_failure") then "🔴"
             elif (. == null or . == "") then "⬜"
             elif . == "cancelled" then "⬜"
             else "⚪" end;
    . as $rj
    | ($rj[0] // []) as $latest
    | [ $latest[] | select(.conclusion == "failure"
                        or .conclusion == "timed_out"
                        or .conclusion == "startup_failure") ] as $failed
    | ( if ($failed | length) == 0 then
          ["• _failed before any job ran — see the <\($run_url)|run>._"]
        else
          ( ($failed[:10] | map(
              . as $leg
              | ([ $rj[] | (map(select(.name == $leg.name)) | .[0].conclusion) | ic ] | add) as $hist
              | "• <\($leg.html_url)|\($leg.name | esc)>  \($hist)"
            ))
            + ( if ($failed | length) > 10
                then ["• … and \(($failed | length) - 10) more legs — see the <\($run_url)|run>."]
                else [] end )
          )
        end
      ) as $legs
    | [ { type: "section",
          text: { type: "mrkdwn",
                  text: ("*\($name)* — failing since *\($since)* (*\($streak)* runs), "
                       + "latest <\($run_url)|#\($run_no)> \($run_date)\n"
                       + ($legs | join("\n"))) } } ]
      + ( if $jira != ""
          then [ { type: "context",
                   elements: [ { type: "mrkdwn",
                                 text: "📇 Tracking <\($jira_base)/\($jira)|\($jira)>" } ] } ]
          else [] end )
      + [ { type: "divider" } ]
    ' <<<"$runs_jobs")

  jq -c '.[]' <<<"$section_blocks" >> "$sections"   # append this workflow's blocks
  failing=$((failing + 1))
  echo "Collected $wffile ($wfname): streak=$streak_disp"

done <"$workflows"

# ---------------------------------------------------------------------------
# 6. Post ONE aggregated digest for the repo (failures, or an all-green ping).
#    `text` is the notification fallback; `blocks` render the digest.
# ---------------------------------------------------------------------------
today=$(date -u '+%Y-%m-%d')
if [[ "$failing" -eq 0 ]]; then
  payload=$(jq -n \
    --arg repo "$REPO_NAME" --arg today "$today" '
    { text: ("🟢 \($repo): all nightlies green — \($today)"),
      blocks: [
        { type: "header",
          text: { type: "plain_text", text: "🟢 \($repo) — all nightlies green (\($today))" } },
        { type: "context",
          elements: [ { type: "mrkdwn",
            text: "reported by nightly-report" } ] }
      ] }')
else
  payload=$(jq -s \
    --arg repo "$REPO_NAME" --arg today "$today" --arg n "$failing" '
    { text: ("🔴 \($repo): \($n) nightly workflow(s) failing — \($today)"),
      blocks: (
        [ { type: "header",
            text: { type: "plain_text", text: "🔴 \($repo) — nightly failures (\($today))" } } ]
        + .
        + [ { type: "context",
              elements: [ { type: "mrkdwn",
                text: "history: newest → oldest · 🟢 pass 🔴 fail ⬜ no-run · reported by nightly-report" } ] } ]
      ) }' "$sections")
fi

if [[ "$DRY_RUN" == "true" ]]; then
  echo "--- DRY RUN — would post this digest for $REPO ---"
  jq . <<<"$payload"
else
  post_to_slack "$payload"
  if [[ "$failing" -eq 0 ]]; then
    echo "Posted all-green digest for $REPO."
  else
    echo "Posted digest for $REPO ($failing workflow(s))."
  fi
fi
