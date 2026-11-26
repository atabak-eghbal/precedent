#!/usr/bin/env bash
# Precedent commit guard for Claude Code (PreToolUse hook on Bash).
# Blocks `git commit` until the staged diff has been checked with Precedent's check-diff tool. check-diff returns a
# receipt "<fingerprint>:<verdict>" for the exact diff it checked; `commit-guard.sh --mark <receipt>` accepts it only
# if the fingerprint matches the staged diff and the verdict is not a conflict. Any later change to the staged files
# needs a new check.
set -euo pipefail

stamp_file() { echo "$(git rev-parse --git-dir)/precedent-checked"; }
# Same fingerprint as the server: trailing spaces and trailing blank lines ignored, SHA-256 of the rest.
fingerprint() {
  git diff --cached | python3 -c '
import sys, hashlib
lines = [l.rstrip(" \t") for l in sys.stdin.read().replace("\r", "").split("\n")]
while lines and lines[-1] == "":
    lines.pop()
print(hashlib.sha256("\n".join(lines).encode()).hexdigest())'
}

if [[ "${1:-}" == "--mark" ]]; then
  receipt="${2:-}"
  fp="${receipt%%:*}"
  verdict="${receipt##*:}"
  if [[ -z "$receipt" || "$fp" == "$receipt" ]]; then
    echo "Precedent: pass the receipt from check-diff, e.g. --mark <fingerprint>:clear" >&2; exit 1
  fi
  if [[ "$verdict" != "clear" && "$verdict" != "related" ]]; then
    echo "Precedent: the check did not pass ($verdict); fix the flagged lines, split an oversized change, or ask the decision owner." >&2; exit 1
  fi
  if [[ "$fp" != "$(fingerprint)" ]]; then
    echo "Precedent: this receipt is for a different diff; check the current staged diff again." >&2; exit 1
  fi
  fingerprint > "$(stamp_file)"
  echo "Precedent: staged diff checked ($verdict); commit allowed."
  exit 0
fi

input="$(cat)"
is_commit="$(printf '%s' "$input" | python3 -c '
import json, re, sys
cmd = json.load(sys.stdin).get("tool_input", {}).get("command", "")
# git, any global options (-C dir, -c k=v, --no-pager ...), then the commit subcommand.
pat = r"(^|[;&|(\s])git(\s+(-C|-c)\s+\S+|\s+--?[\w-]+(=\S+)?)*\s+commit(\s|$)"
print("yes" if re.search(pat, cmd) else "no")' 2>/dev/null || echo no)"
[[ "$is_commit" == "yes" ]] || exit 0
git rev-parse --git-dir >/dev/null 2>&1 || exit 0
deny() { python3 -c 'import json,sys; print(json.dumps({"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":sys.argv[1]}}))' "$1"; exit 0; }
# commit -a / --all / -am stages files inside the commit, after any check: require explicit staging instead.
is_all="$(printf '%s' "$input" | python3 -c '
import json, re, sys
cmd = json.load(sys.stdin).get("tool_input", {}).get("command", "")
m = re.search(r"\bcommit\b(.*)", cmd)
args = m.group(1) if m else ""
print("yes" if re.search(r"(^|\s)(--all|-[a-zA-Z]*a[a-zA-Z]*)(\s|$)", args) else "no")' 2>/dev/null || echo no)"
chain_add="$(printf '%s' "$input" | python3 -c '
import json, re, sys
cmd = json.load(sys.stdin).get("tool_input", {}).get("command", "")
m = re.search(r"\bgit\b[^;&|]*\bcommit\b", cmd)
print("yes" if m and re.search(r"\bgit\s+(add|stage|rm|mv)\b", cmd[: m.start()]) else "no")' 2>/dev/null || echo no)"
if [[ "$chain_add" == "yes" ]]; then
  deny "Precedent: run git add as its own step, check the staged diff with check-diff, run $0 --mark <receipt>, then commit."
fi
has_paths="$(printf '%s' "$input" | python3 -c '
import json, re, shlex, sys
cmd = json.load(sys.stdin).get("tool_input", {}).get("command", "")
m = re.search(r"\bcommit\b(.*?)(?:&&|\|\||;|$)", cmd)
try:
    args = shlex.split(m.group(1)) if m else []
except ValueError:
    args = []
takes_value = {"-m", "--message", "-F", "--file", "-C", "-c", "--author", "--date", "-t", "--template", "--fixup", "--squash"}
skip = False
paths = False
for a in args:
    if skip:
        skip = False
        continue
    if a in takes_value:
        skip = True
        continue
    if a == "--":
        paths = True
        break
    if not a.startswith("-"):
        paths = True
        break
print("yes" if paths else "no")' 2>/dev/null || echo no)"
if [[ "$has_paths" == "yes" ]]; then
  deny "Precedent: commit the staged changes, not paths: run git add for those files, check the staged diff with check-diff, run $0 --mark <receipt>, then git commit -m."
fi
if [[ "$is_all" == "yes" ]]; then
  deny "Precedent: stage the files with git add instead of committing with -a, check the staged diff with check-diff, run $0 --mark <receipt>, then commit."
fi
[[ -n "$(git diff --cached --name-only)" ]] || exit 0

if [[ -f "$(stamp_file)" && "$(cat "$(stamp_file)")" == "$(fingerprint)" ]]; then
  exit 0
fi

reason="Precedent: check the staged change against your team's recorded decisions before committing. Call the Precedent MCP tool check-diff with diff = the exact output of \`git diff --cached\` and intent = the commit message. If the verdict is conflict, do not commit: fix the flagged lines or tell the user which decision blocks it (id, file:line, owner). Otherwise run \`$0 --mark <receipt>\` with the receipt from check-diff, then commit again."
python3 -c 'import json,sys; print(json.dumps({"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":sys.argv[1]}}))' "$reason"
