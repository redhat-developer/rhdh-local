#!/usr/bin/env python3
"""End of life one rhdh-local release branch.

Adds the branch to the exclusion list of the nightly workflow's
discover-branches job (which otherwise keeps testing the latest three
release branches), removes it from the matrix in
.github/workflows/sync-lightspeed-configs.yaml, and appends a Renovate
"enabled: false" rule for the branch to the repository-root renovate.json,
creating the packageRules key when it does not exist yet.

Run once per target branch by the caller: first on a branch based on
dev, then on a branch based on main. main is the repository's default
branch: GitHub runs scheduled workflows only from the default branch's
workflow file, and Renovate reads renovate.json only from the default
branch, so only the main-side edit takes effect. The dev-side edit
keeps release branches cut from dev inheriting the exclusion, so
release-tag merges into main stay conflict-free.

The caller names the branch; no assumption is made about release cadence
or how many streams are supported in parallel. The branch must exist on
the queried remote (--remote, origin by default), and the stream must
have shipped at least one x.y.* release tag.

Never stages, commits, fetches, pushes, or opens a pull request.
Dry-run by default; pass --write to apply the edits. JSON goes to stdout;
the log goes to stderr.
"""

from __future__ import annotations

import argparse
import difflib
import json
import re
import subprocess
import sys
from pathlib import Path

RELEASE_BRANCH = re.compile(r"^release-[0-9]+\.[0-9]+$")
BARE_BRANCH_VERSION = re.compile(r"^[0-9]+\.[0-9]+$")
FULL_VERSION = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+$")

NIGHTLY_FILE = ".github/workflows/nightly.yaml"
LIGHTSPEED_FILE = ".github/workflows/sync-lightspeed-configs.yaml"
RENOVATE_FILE = "renovate.json"


def log(message: str) -> None:
    print(message, file=sys.stderr)


def die(message: str, code: int = 2) -> None:
    log(f"error: {message}")
    raise SystemExit(code)


def normalize_branch(value: str) -> str:
    if RELEASE_BRANCH.fullmatch(value):
        return value
    if BARE_BRANCH_VERSION.fullmatch(value):
        return f"release-{value}"
    if FULL_VERSION.fullmatch(value):
        # EOL x.y.z is the same as EOL x.y: every z-stream tag belongs to
        # the same release-x.y branch.
        return f"release-{value.rsplit('.', 1)[0]}"
    die(f"not a release branch (expected release-x.y, x.y, or x.y.z): {value}")


def validate_branch(root: Path, branch: str, remote: str) -> None:
    minor = branch.removeprefix("release-")
    result = subprocess.run(
        ["git", "-C", str(root), "ls-remote", remote, f"refs/heads/{branch}"],
        check=False,
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        die(f"could not query {remote} branches: {result.stderr.strip()}")
    if not result.stdout.strip():
        die(f"branch {branch} does not exist on {remote}")
    result = subprocess.run(
        ["git", "-C", str(root), "ls-remote", remote, f"refs/tags/{minor}.*"],
        check=False,
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        die(f"could not query {remote} tags: {result.stderr.strip()}")
    if not result.stdout.strip():
        die(f"no {minor}.* release tag on {remote}; {branch} has not shipped a release")


def apply_edit(root: Path, relpath: str, new_text: str, write: bool) -> bool:
    path = root / relpath
    old_text = path.read_text()
    if old_text == new_text:
        log(f"unchanged  {relpath}")
        return False
    log(f"update     {relpath}")
    if write:
        path.write_text(new_text)
    else:
        sys.stderr.writelines(
            difflib.unified_diff(
                old_text.splitlines(keepends=True),
                new_text.splitlines(keepends=True),
                fromfile=relpath,
                tofile=f"{relpath} (new)",
            )
        )
    return True


def edit_nightly_exclusion(root: Path, branch: str, write: bool) -> bool:
    # the discover-branches job keeps the latest three release branches;
    # an EOL branch is excluded explicitly so it stops being tested
    # immediately, however recent it is
    path = root / NIGHTLY_FILE
    lines = path.read_text().splitlines(keepends=True)
    filter_idx = None
    for i, line in enumerate(lines):
        if ".filter(name => /^release-" in line and ".test(name)" in line:
            filter_idx = i
            break
    if filter_idx is None:
        die(f"could not find the release-branch filter in {NIGHTLY_FILE}")
    if "eolBranches.includes(name)" in lines[filter_idx]:
        for i, line in enumerate(lines):
            if "const eolBranches = [" in line:
                quoted = f'"{branch}"'
                if quoted in line:
                    log(f"nightly discovery already excludes {branch}")
                    return False
                indent = line[: len(line) - len(line.lstrip())]
                inner = line.strip()
                array_part = inner[inner.index("[") + 1 : inner.rindex("]")]
                entries = [e.strip() for e in array_part.split(",") if e.strip()]
                entries.append(quoted)
                new_line = f'{indent}const eolBranches = [{", ".join(entries)}];\n'
                new_text = "".join(lines[:i] + [new_line] + lines[i + 1:])
                return apply_edit(root, NIGHTLY_FILE, new_text, write)
        die(f"could not find the eolBranches list in {NIGHTLY_FILE}")
    prev = filter_idx - 1
    while prev >= 0 and not lines[prev].strip():
        prev -= 1
    stmt_indent = lines[prev][: len(lines[prev]) - len(lines[prev].lstrip())]
    inserted = [
        f"{stmt_indent}// EOL branches are excluded from the discovered set, however recent they are\n",
        f'{stmt_indent}const eolBranches = ["{branch}"];\n',
    ]
    new_filter = lines[filter_idx].replace(
        ".test(name))", ".test(name) && !eolBranches.includes(name))", 1
    )
    new_text = "".join(
        lines[:prev]
        + inserted
        + lines[prev:filter_idx]
        + [new_filter]
        + lines[filter_idx + 1:]
    )
    return apply_edit(root, NIGHTLY_FILE, new_text, write)


def edit_lightspeed_matrix(root: Path, branch: str, write: bool) -> bool:
    # handles both entry styles: plain "- <branch>" lines under a "branch:"
    # key, and include-style "- branch: <name>" objects with deeper-indented
    # sibling keys
    plain_entry = re.compile(r"^[ \t]*-[ \t]*" + re.escape(branch) + r"[ \t]*$")
    obj_entry = re.compile(
        r"^([ \t]*)-[ \t]*branch:[ \t]*" + re.escape(branch) + r"[ \t]*$"
    )
    path = root / LIGHTSPEED_FILE
    lines = path.read_text().splitlines(keepends=True)
    removes: set[int] = set()
    found = False
    emptied = False
    i = 0
    while i < len(lines):
        if re.match(r"^[ \t]*branch:[ \t]*$", lines[i]):
            j = i + 1
            block: list[int] = []
            while j < len(lines) and re.match(r"^[ \t]*-[ \t]*\S", lines[j]):
                block.append(j)
                j += 1
            hits = [k for k in block if plain_entry.match(lines[k])]
            if hits:
                found = True
                if len(block) == len(hits):
                    emptied = True
                else:
                    removes.update(hits)
            i = j
        else:
            i += 1
    for i, line in enumerate(lines):
        if i in removes:
            continue
        match = obj_entry.match(line)
        if not match:
            continue
        found = True
        indent_width = len(match.group(1))
        end = i + 1
        while end < len(lines):
            stripped = lines[end].lstrip()
            if not stripped or stripped.startswith("#"):
                break
            if len(lines[end]) - len(lines[end].lstrip()) <= indent_width:
                break
            end += 1
        removes.update(range(i, end))
    if not found:
        log(f"no lightspeed matrix entry for {branch} (already removed)")
        return False
    remaining = 0
    i = 0
    while i < len(lines):
        if re.match(r"^[ \t]*branch:[ \t]*$", lines[i]):
            j = i + 1
            while j < len(lines) and re.match(r"^[ \t]*-[ \t]*\S", lines[j]):
                if j not in removes:
                    remaining += 1
                j += 1
            i = j
        else:
            i += 1
    for k, line in enumerate(lines):
        if k not in removes and re.match(r"^[ \t]*-[ \t]*branch:[ \t]*\S", line):
            remaining += 1
    if remaining == 0 or emptied:
        log(f"warning: {LIGHTSPEED_FILE} would have an empty matrix; left unchanged, fix it by hand")
        return False
    new_text = "".join(line for k, line in enumerate(lines) if k not in removes)
    return apply_edit(root, LIGHTSPEED_FILE, new_text, write)


def find_package_rules_end(lines: list[str]) -> int | None:
    depth = 0
    started = False
    for i, line in enumerate(lines):
        instr = False
        for j, char in enumerate(line):
            if char == '"':
                instr = not instr
                continue
            if instr:
                continue
            if not started and char == "[" and '"packageRules"' in line[:j]:
                started = True
            if started:
                if char == "[":
                    depth += 1
                elif char == "]":
                    depth -= 1
                    if depth == 0:
                        return i
    return None


def edit_renovate(root: Path, branch: str, write: bool) -> bool:
    text = (root / RENOVATE_FILE).read_text()
    if f'["{branch}"]' in "".join(text.split()):
        log(f"renovate already disables {branch}")
        return False
    lines = text.splitlines(keepends=True)
    endline = find_package_rules_end(lines)
    if (
        endline is not None
        and endline >= 1
        and re.match(r"^[ \t]*\}[ \t\r\n]*$", lines[endline - 1])
    ):
        # packageRules exists: insert the rule before the array closes,
        # matching the indentation of the last entry
        indent = " " * (len(lines[endline - 1]) - len(lines[endline - 1].lstrip()))
        rule = [
            f"{indent}{{\n",
            f'{indent}  "description": "{branch} is end-of-life: no dependency updates",\n',
            f'{indent}  "matchBaseBranches": ["{branch}"],\n',
            f'{indent}  "enabled": false\n',
            f"{indent}}}\n",
        ]
        new_lines = (
            lines[: endline - 1]
            + [lines[endline - 1].rstrip("\n") + ",\n"]
            + rule
            + lines[endline:]
        )
    else:
        # no packageRules key yet: add one before the closing brace,
        # matching the file's top-level indentation
        idx = len(lines) - 1
        while idx >= 0 and not lines[idx].strip():
            idx -= 1
        if idx < 0 or lines[idx].strip() != "}":
            die(f"could not insert packageRules entry in {RENOVATE_FILE}")
        body = list(lines[:idx])
        j = len(body) - 1
        while j >= 0 and not body[j].strip():
            j -= 1
        if j < 0:
            die(f"could not insert packageRules entry in {RENOVATE_FILE}")
        if not body[j].rstrip().endswith(","):
            body[j] = body[j].rstrip("\n") + ",\n"
        key_indent = "  "
        for line in body:
            stripped = line.strip()
            if stripped and stripped not in ("{", "}"):
                key_indent = line[: len(line) - len(line.lstrip())]
                break
        rule = [
            f'{key_indent}"packageRules": [\n',
            f"{key_indent}  {{\n",
            f'{key_indent}    "description": "{branch} is end-of-life: no dependency updates",\n',
            f'{key_indent}    "matchBaseBranches": ["{branch}"],\n',
            f'{key_indent}    "enabled": false\n',
            f"{key_indent}  }}\n",
            f"{key_indent}]\n",
        ]
        new_lines = body + rule + lines[idx:]
    new_text = "".join(new_lines)
    try:
        json.loads(new_text)
    except json.JSONDecodeError:
        die(f"{RENOVATE_FILE} would be invalid JSON")
    return apply_edit(root, RENOVATE_FILE, new_text, write)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=(
            "End of life one rhdh-local release branch. Prints one JSON "
            "object. Does not commit or push."
        )
    )
    parser.add_argument("--root", required=True, help="rhdh-local repository root")
    parser.add_argument(
        "--branch",
        required=True,
        help="EOL branch, e.g. release-1.9, 1.9, or 1.9.5",
    )
    parser.add_argument(
        "--remote",
        default="origin",
        help="remote to validate against (default: origin)",
    )
    parser.add_argument(
        "--write",
        action="store_true",
        help="apply the edits (default: dry-run, prints a diff)",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    root = Path(args.root).expanduser().resolve()
    if not (root / ".github").is_dir():
        die(f"not a repository root: {root}")

    branch = normalize_branch(args.branch)
    validate_branch(root, branch, args.remote)
    log(f"eol={branch}")

    files: list[str] = []
    if edit_nightly_exclusion(root, branch, args.write):
        files.append(NIGHTLY_FILE)
    if edit_lightspeed_matrix(root, branch, args.write):
        files.append(LIGHTSPEED_FILE)
    if edit_renovate(root, branch, args.write):
        files.append(RENOVATE_FILE)

    changed = bool(files)
    if not changed:
        log("nothing to do")
    elif not args.write:
        log("dry-run: no files written (use --write to apply)")

    payload = {
        "eol_branch": branch,
        "changed": changed,
        "remote": args.remote,
        "write": args.write,
        "root": str(root),
        "files": files,
    }
    json.dump(payload, sys.stdout, indent=2, sort_keys=True)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
