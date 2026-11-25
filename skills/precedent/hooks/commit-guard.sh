#!/usr/bin/env bash
# Precedent commit guard for Claude Code (PreToolUse hook on Bash).
# Blocks `git commit` until the staged diff has been checked with Precedent's check-diff tool. After a check that
# is not a conflict, the agent records it with `commit-guard.sh --mark`; any later change to the staged diff
# requires a new check.
set -euo pipefail

stamp_file() { echo "$(git rev-parse --git-dir)/precedent-checked"; }
staged_hash() { git diff --cached | shasum -a 256 | cut -d' ' -f1; }

if [[ "${1:-}" == "--mark" ]]; then
  staged_hash > "$(stamp_file)"
  echo "Precedent: staged diff marked as checked."
  exit 0
fi

input="$(cat)"
cmd="$(printf '%s' "$input" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("tool_input",{}).get("command",""))' 2>/dev/null || true)"
[[ "$cmd" =~ git[[:space:]]+commit ]] || exit 0
git rev-parse --git-dir >/dev/null 2>&1 || exit 0
[[ -n "$(git diff --cached --name-only)" ]] || exit 0

if [[ -f "$(stamp_file)" && "$(cat "$(stamp_file)")" == "$(staged_hash)" ]]; then
  exit 0
fi

reason="Precedent: check the staged change against your team's recorded decisions before committing. Call the Precedent MCP tool check-diff with diff = the output of \`git diff --cached\` and intent = the commit message. If the verdict is conflict, do not commit: fix the flagged lines or tell the user which decision blocks it (id, file:line, owner). If it is not a conflict, run \`$0 --mark\` and commit again."
python3 -c 'import json,sys; print(json.dumps({"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":sys.argv[1]}}))' "$reason"
