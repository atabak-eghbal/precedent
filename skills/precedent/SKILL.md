---
name: precedent
description: Before implementing a Jira ticket or making an architectural change, check the plan against the team's recorded decisions through the Precedent MCP server, and follow the result. Use at the start of any implementation task in a repository whose team uses Precedent.
---

# Precedent for coding agents

Your team records its technical decisions (for example "no session data in browser storage" or "only the
payments-gateway talks to card processors") in Precedent, a Forge app for Jira and Confluence. Its MCP
server lets you check a plan against those decisions before you write code, so you do not build something the team
already ruled out.

## Setup (once)

1. A site admin enables "Expose tools to MCP-compatible apps" for Precedent in
   admin.atlassian.com > Apps > Sites > (site) > Connected apps > Precedent (every installation).
2. Add the server to your client, for example in Claude Code:
   `claude mcp add --transport http precedent https://mcp.atlassian.com/forge/a98d10aa-4faa-4e3b-bd4a-7ead76e292bc`
   then run `/mcp`, choose the server and sign in with your Atlassian account.
3. Optional but recommended: make the check part of committing. Copy `hooks/commit-guard.sh` into the repository
   and add it as a Claude Code hook in `.claude/settings.json`:

   ```json
   { "hooks": { "PreToolUse": [ { "matcher": "Bash",
       "hooks": [ { "type": "command", "command": "skills/precedent/hooks/commit-guard.sh" } ] } ] } }
   ```

   `git commit` (including `git -C dir commit` and similar) is then blocked until the staged diff has been checked
   with `check-diff`; any later change to the staged files needs a new check.

## When to use

At the start of any task that implements a ticket, adds a dependency, changes storage, APIs, logging, payments,
frontend frameworks, or anything architectural. Also when the user asks "are we allowed to ...".

## Steps

1. Write a two to five sentence plan: what you will change and how (libraries, storage, services, endpoints).
2. Call `check-plan` with `text` set to the plan and `paths` set to the files you expect to touch
   (comma separated). If you are working from a ticket, you may call `check-work-item` with its key instead.
3. Act on `verdict`:
   - `conflict`: do not implement the plan as written. Tell the user which decision it conflicts with (id, title,
     owner, quoted evidence) and propose a compliant alternative based on the decision's statement. Implement the
     alternative only after the user agrees, or stop if they want to ask the owner.
   - `related`: proceed, and keep the related decisions in mind; mention them in your summary.
   - `clear`: proceed.
4. Before committing, call `check-diff` with `diff` set to the output of `git diff --cached` and `intent` set to the
   commit message. It checks only the lines you added, file by file, and reports conflicts as `file:line`. On a
   conflict, fix those lines or stop and tell the user; otherwise commit. With the hook installed, first run
   `hooks/commit-guard.sh --mark <receipt>` with the `receipt` from check-diff: it is accepted only for the exact
   staged diff that was checked, and never for a conflict.
5. When the user and the owner agree to change a past decision, record the new one with `record-decision`
   (with `supersedes` set to the old id) instead of silently diverging.

## Other tools

- `search-decisions`: "what have we decided about X?" before you choose a technology.
- `get-decision`: full rationale, triggers and supersede chain for one decision.
- `check-my-work`: every Jira work item assigned to you (via Teamwork Graph) checked at once.

The verdict comes from the app's deterministic matcher over the recorded decisions, not from a model: treat a
conflict as authoritative and cite the decision id.
