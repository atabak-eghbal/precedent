---
name: decision-check
description: Check a Jira work item, a plan or a proposal against the team's recorded decisions (Decision Guardrails) before work starts, and explain any conflict with its evidence, owner and source. Use whenever someone plans, scopes or reviews work.
allowed-tools: check-work-item check-plan search-decisions
---

# Decision check

Use this skill when a user is about to start, scope, estimate or review a piece of work, or asks whether something
"is allowed", "was decided" or "goes against" a past choice.

## Steps

1. If the work is a Jira work item, call `check-work-item` with its key (or none, when one is open).
   Otherwise call `check-plan` with the plan text in plain words, including the technical approach.
2. Read `verdict`. It is computed by the app from the recorded decisions; never change it.
   - `conflict`: list each conflicting decision with its id, title, the quoted evidence, owner and source.
     Offer three options: change the approach to comply, ask the owner, or supersede the decision.
   - `related`: say there is no conflict, and name the related decisions in one line each.
   - `clear`: say no recorded decision applies, and how many were checked.
3. If the user asks why a decision exists, call `search-decisions` with its id or topic and quote the rationale.

## Style

Short. Lead with the verdict. Always cite decision ids such as DEC-3.
