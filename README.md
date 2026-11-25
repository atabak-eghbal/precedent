<div align="center">

# Decision Guardrails

**Decisions your team already made become live guardrails.**
New Jira work, and the plans of AI coding agents, are checked against them before anyone builds the wrong thing.

A Forge app for Jira and Confluence with a Rovo agent, an MCP server for coding agents, and Teamwork Graph integration.

[Quick start](#quick-start-about-5-minutes) · [How it works](#how-it-works) · [Evaluation](#evaluation) · [For coding agents](skills/decision-guardrails/SKILL.md)

</div>

---

## The problem

Teams decide things in architecture reviews, incident reviews and meeting notes: *"no session data in browser
storage"*, *"only the payments gateway talks to card processors"*, *"order status comes from events, not polling"*.
Months later a ticket, a new hire or an AI coding agent re-introduces the option the team ruled out. The cost shows up
as rework, security findings and meetings that re-argue settled questions.

Existing decision logs are passive registers: you have to remember to look. Decision Guardrails checks new work
against past decisions automatically, everywhere work is planned: in Jira, in Rovo, and inside coding agents such as
Claude Code and Cursor through MCP.

## What it does

| Where | What happens |
|---|---|
| **Jira work item** | A *Decision Guardrails* panel shows the verdict (conflict, related, clear) with the exact words that triggered it, the decision, its owner, date and source page. **Ask owner** posts a comment for the owner; **Proceed anyway** records a reason on the audit trail. |
| **Every create and edit** | A product trigger checks the work item in the background and labels conflicts `decision-conflict` (searchable with JQL, visible on boards). |
| **Decision Register** (Jira apps menu) | All decisions with status and supersede chains; *My work* (your assigned items across spaces, via Teamwork Graph); *Try a check* on any text; *Record a decision*; *Activity*; one-click *Demo setup*. |
| **Rovo agent** | "Does this work item go against anything we decided?", "What have we decided about X?", and "Capture the decisions on this page": it reads a Confluence page, proposes structured decisions, and records the ones you confirm. |
| **MCP for coding agents** | `check-plan`, `check-work-item`, `search-decisions`, `get-decision`, `record-decision`, `check-my-work`. An open-source [SKILL.md](skills/decision-guardrails/SKILL.md) tells Claude Code or Cursor to check its plan before implementing a ticket. |
| **Teamwork Graph** | Every decision is published to the graph as a Document, so Rovo Search and Chat find "what we decided" across the organization. *My work* reads the user's assigned Jira work from the graph. |

## How it works

1. **A decision is a structured guardrail**: statement, rule kind (forbid, require, prefer), *violation triggers*
   (phrases, alternatives `a|b`, or combinations `a|b + c|d` that would appear in work that breaks it), *compliance cues*, scope (spaces, file paths), owner, source,
   status, and supersede links.
2. **Rovo captures decisions** from Confluence pages and proposes triggers; a person approves them. Decisions can also
   be recorded in the Register or by an agent through MCP.
3. **Code decides, the model explains.** A deterministic matcher checks text against every active decision: phrase
   matching with camelCase splitting and light stemming, negation handling ("*remove* localStorage" complies),
   compliance cues ("server-side" near "session storage" complies), path and space scope, and superseded decisions
   reported as history rather than conflicts. Every conflict quotes the evidence from the original text.
4. **Rovo and coding agents explain and act** on the verdict; they cannot change it.
5. **Decisions evolve**: superseding a decision updates every check and the graph; acknowledgements and owner requests
   form an audit trail.

All data stays on Atlassian: Forge storage, Forge functions, no external services and no paid LLM calls.

```mermaid
flowchart LR
  C[Confluence page] -->|Rovo agent: read + propose| R[(Decision store<br/>Forge KVS)]
  U[Register form] --> R
  A[Coding agent via MCP] -->|record-decision| R
  R --> M{Deterministic<br/>matcher}
  J[Jira create / edit trigger] --> M
  P[Work item panel] --> M
  A -->|check-plan| M
  M -->|verdict + evidence| P
  M -->|label decision-conflict| J
  R -->|graph:connector| G[(Teamwork Graph)]
  G -->|Rovo Search / Chat| S[Everyone]
  G -->|assigned work| W[My work]
```

## Quick start (about 5 minutes)

Requirements: a Jira + Confluence Cloud site where you are an admin (a free Atlassian developer site works), with Rovo
enabled.

1. **Install** from the installation link: install into Jira, then into Confluence on the same site
   (the Confluence install is needed to read and create pages).
2. **Create the demo workspace**: in Jira open **Apps > Decision Register > Demo setup**, keep the space key `PAY` and
   click **Set up demo workspace**. It creates a Confluence space `PAYENG` (one source page per decision plus a meeting
   page to capture from) and a Jira space `PAY` with nine work items (five conflicts, two compliant look-alikes, two
   unrelated), and assigns three of them to you.
3. **See it in Jira**: open `PAY-1` and the *Decision Guardrails* panel; filter the board by label
   `decision-conflict`; edit a work item to add "store it in MongoDB" and watch the label appear.
4. **Try Rovo**: open Rovo chat, pick the **Decision Guardrails** agent and ask *"What have we decided about order
   status?"*. On the Confluence page *Platform sync: November 2026*, ask it to *"Capture the decisions on this page"*.
5. **Optional, Teamwork Graph publishing**: admin.atlassian.com > Apps > Sites > your site > Connected apps >
   Decision Guardrails (Jira) > **Connections > Connect**. Decisions then appear in Rovo Search within minutes.
6. **Optional, MCP from Claude Code**: in the same Connected apps page enable **Expose tools to MCP-compatible apps**
   on every installation, then
   `claude mcp add --transport http decision-guardrails https://mcp.atlassian.com/forge/<app-id>`, run `/mcp`, sign in,
   and ask Claude Code to implement `PAY-1`.

## Evaluation

The verdict must be right on inputs nobody tuned for, so the matcher is measured on frozen held-out sets that are
committed before their first run ([app/eval](app/eval)).

Headline (run 5, blind, 40 cases written by a separate case writer that saw only the decision statements):

| Conflict precision | Conflict recall | All verdicts correct |
|---|---|---|
| **0.94** (95% CI 0.73-0.99) | **0.80** (95% CI 0.58-0.92) | **33/40** |

How we got there, honestly: a first developer-written set (precision 0.91, recall 0.62) exposed three general bugs. A
second, blind set showed that single trigger phrases cap recall at 0.47, because many decisions are combinations
("personal data" near "logging"). That led to paired-term rules (`log|analytics + email|address`), measured on a third
blind set that has not been used for tuning. All five runs, with commits and the remaining misses, are in
[app/eval/NOTES.md](app/eval/NOTES.md).
Unit tests: `cd app && npm test`. Evaluation: `node eval/run.js eval/heldout.json`.

## Limitations

- Matching is lexical by design (predictable, explainable, testable). Blind recall is 0.80: indirect phrasings
  ("refresh the order each minute"), code-only descriptions and vendor names missing from a rule are not flagged.
  Better rules are the remedy, not a hidden model.
- Calls from external MCP clients may lack per-user Atlassian consent. The app then reads a work item as the app only
  after Jira confirms the caller can view it, and *check-my-work* falls back from Teamwork Graph to a
  permission-filtered Jira search and says so.
- Teamwork Graph has no custom "Decision" type yet; decisions are published as Documents.
- Demo owners are fictional names, so *Ask owner* mentions them by name rather than by account.

## Repository

| Path | Contents |
|---|---|
| `app/manifest.yml` | Forge modules: work item panel, global page, Rovo agent, actions, `rovo:skill`, `rovo:mcp`, `graph:connector`, product trigger |
| `app/src/domain/` | Matcher, text processing, seeded decisions, demo content (pure, unit-tested) |
| `app/src/` | Storage, Jira/Confluence access, actions, Teamwork Graph read and connector, triggers, resolvers |
| `app/src/frontend/` | UI Kit screens: work item panel and Decision Register |
| `app/skills/decision-check/` | Reusable Rovo skill |
| `skills/decision-guardrails/` | Open-source SKILL.md for MCP coding agents |
| `app/eval/` | Frozen held-out sets, runner, results and notes |

## License

MIT
