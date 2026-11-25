---
name: decision-guardrails
description: Before implementing a Jira ticket or making an architectural change, check the plan against the team's recorded decisions through the Decision Guardrails MCP server, and follow the result. Use at the start of any implementation task in a repository whose team uses Decision Guardrails.
---

# Decision Guardrails for coding agents

Your team records its technical decisions (for example "no session data in browser storage" or "only the
payments-gateway talks to card processors") in Decision Guardrails, a Forge app for Jira and Confluence. Its MCP
server lets you check a plan against those decisions before you write code, so you do not build something the team
already ruled out.

## Setup (once)

1. A site admin enables "Expose tools to MCP-compatible apps" for Decision Guardrails in
   admin.atlassian.com > Apps > Sites > (site) > Connected apps > Decision Guardrails (every installation).
2. Add the server to your client, for example in Claude Code:
   `claude mcp add --transport http decision-guardrails https://mcp.atlassian.com/forge/<app-id>`
   then run `/mcp`, choose the server and sign in with your Atlassian account.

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
4. When the user and the owner agree to change a past decision, record the new one with `record-decision`
   (with `supersedes` set to the old id) instead of silently diverging.

## Other tools

- `search-decisions`: "what have we decided about X?" before you choose a technology.
- `get-decision`: full rationale, triggers and supersede chain for one decision.
- `check-my-work`: every Jira work item assigned to you (via Teamwork Graph) checked at once.

The verdict comes from the app's deterministic matcher over the recorded decisions, not from a model: treat a
conflict as authoritative and cite the decision id.
