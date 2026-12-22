<div align="center">

# Precedent

*Decision guardrails for Jira, Rovo and AI coding agents*

**Nine months ago your team ruled something out. Today an AI agent is about to build it anyway.**

Precedent turns the decisions your team already made in Confluence into guardrails that Jira work and AI
coding agents are checked against, with the evidence, the owner and the source, before anyone builds the wrong thing.

[![Watch the demo](https://img.youtube.com/vi/IET9fFtrmE4/maxresdefault.jpg)](https://youtu.be/IET9fFtrmE4)

[Demo video (2 min)](https://youtu.be/IET9fFtrmE4) · [Quick start](#quick-start-about-5-minutes) · [How it works](#how-it-works) · [Evaluation](#evaluation) · [For coding agents](skills/precedent/SKILL.md)

</div>

> **The moment:** Claude Code is asked to implement *"remember the guest cart between visits"*. Before writing code it
> calls Precedent over MCP and gets back: *conflict with DEC-3 "No session or cart data in browser storage",
> decided Mar 3 in Security review SR-14, owner Dana Whitlock; evidence: "save the cart to [localStorage]"*. The agent
> switches to the server-side cart API. The same check flags the PM's ticket in Jira, and Rovo can tell anyone what
> was decided and why.


| In Jira: the conflict, with evidence, owner and source | In Rovo Search: the decision answers the question |
|---|---|
| <img src="docs/images/jira-panel.png" alt="Precedent panel on a Jira work item showing a conflict with DEC-3" width="440"> | <img src="docs/images/rovo-search.png" alt="Rovo Search answering 'can we store the cart in the browser' with DEC-3" width="440"> |
| **The Precedent Rovo agent checks a plan** | **In Confluence: the page shows what it guards** |
| <img src="docs/images/rovo-agent.png" alt="Precedent Rovo agent flagging a polling plan against DEC-8" width="300"> | <img src="docs/images/confluence-byline.png" alt="Confluence byline popup listing the decision recorded from the page" width="440"> |

<p align="center"><img src="docs/images/decision-register.png" alt="Decision Register with conflict findings per decision" width="880"><br>
<em>The Decision Register: every decision, its rule, owner and source, and how many conflicts it has caught.</em></p>

## Why this is different

| | Passive decision logs (Marketplace) | Rovo Decision Director | Rules files (CLAUDE.md, .cursorrules, ADR tools) | **Precedent** |
|---|---|---|---|---|
| Where decisions come from | Typed into a register | The decision doc under review | Hand-written in the repo | Captured from Confluence pages by Rovo, approved by a person |
| Checks new work | No | No (helps you decide) | Only inside one repo's agent | Every Jira create/edit, any plan, any MCP agent |
| Same rule for PMs and agents | No | No | No (developers only) | Yes |
| Evidence, owner, source, supersede history | Partly | No | No | Yes |
| Org-wide findability | App only | Rovo | No | Teamwork Graph, so Rovo Search and Chat |

Decision Director helps you make a decision; Precedent makes sure it holds.

## The problem

Teams decide things in architecture reviews, incident reviews and meeting notes: *"no session data in browser
storage"*, *"only the payments gateway talks to card processors"*, *"order status comes from events, not polling"*.
Months later a ticket, a new hire or an AI coding agent re-introduces the option the team ruled out. The cost shows up
as rework, security findings and meetings that re-argue settled questions.

Existing decision logs are passive registers: you have to remember to look. Precedent checks new work
against past decisions automatically, everywhere work is planned: in Jira, in Rovo, and inside coding agents such as
Claude Code and Cursor through MCP.

## What it does

| Where | What happens |
|---|---|
| **Jira work item** | The verdict sits next to the fields (*Precedent: conflict · DEC-3*). The panel shows the exact words that triggered it, the decision, its owner, how long ago it was decided and the source page. **Ask owner** mentions the owner in a comment; **Proceed anyway** records a reason on the audit trail; **Not a conflict** dismisses a false alarm and counts it against the rule. |
| **Every create and edit** | A product trigger checks the work item in the background and labels conflicts `decision-conflict` (searchable with JQL, visible on boards). |
| **Decision Register** (Jira apps menu) | All decisions with status, supersede chains and, per rule, conflicts caught and the false-alarm rate; *My work* (your assigned items across spaces, via Teamwork Graph); *Try a check* on any text; *Record a decision*; *Activity*; one-click *Demo setup*. |
| **Rovo agent** | "Does this work item go against anything we decided?", "What have we decided about X?", and "Capture the decisions on this page": it reads a Confluence page, proposes structured decisions, tests each proposed rule on a violating and a compliant example and on the last 90 days of work, and records the ones you confirm. |
| **MCP for coding agents** | `check-plan` before coding and `check-diff` before committing: it reads the changed lines of a diff (added code, plus removed safeguards and removed route endpoints), applies path-scoped decisions per file, and answers with `file:line` evidence. Also `check-work-item`, `search-decisions`, `get-decision`, `record-decision`, `check-my-work`, `check-my-team`. The open-source [skill](skills/precedent/SKILL.md) ships a Claude Code hook that blocks `git commit` until the staged diff has been checked. |
| **Teamwork Graph** | Each decision (except those captured from read-restricted pages) is published to the graph as a Document linked to the Jira work items it currently flags, so Rovo Search and Chat answer "can we store the cart in the browser?" or "what conflicts with DEC-3?" across the organization. *My work* reads the user's assigned Jira work from the graph; *My team* follows the graph from the user to their teams, the members and everything assigned to them, checks each open item, and flags conflicts that already have a linked pull request ("review it against the decision"), stating its coverage limits. |

## How it works

1. **A decision is a structured guardrail**: statement, rule kind (forbid, require, prefer), *violation triggers*
   (phrases, alternatives `a|b`, or combinations `a|b + c|d` that would appear in work that breaks it), *compliance cues*, scope (spaces, file paths), owner, source,
   status, and supersede links.
2. **Rovo captures decisions** from Confluence pages and proposes triggers; a person approves them. Decisions can also
   be recorded in the Register or by an agent through MCP; those from non-admins and from MCP agents wait for a site
   admin to approve them.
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

**60-second path:** install, open **Apps > Decision Register > Demo setup**, click **Set up demo workspace**, then open
`PAY-1`: the sidebar says *conflict · DEC-3*, and the Precedent panel shows the quoted evidence, the owner and the
source page. Everything below adds Rovo, Confluence, Teamwork Graph and MCP.

Requirements: a Jira + Confluence Cloud site where you are an admin (a free Atlassian developer site works), with Rovo
enabled.

1. **Install** from the installation link into Jira, and add Confluence when asked (one
   installation covers both, with one shared decision store; Confluence is needed to read and create pages).
2. **Create the demo workspace**: in Jira open **Apps > Decision Register > Demo setup**, keep the space key `PAY` and
   click **Set up demo workspace**. It creates a Confluence space `PAYENG` (one source page per decision plus a meeting
   page to capture from) and a Jira space `PAY` with nine work items (five conflicts, two compliant look-alikes, two
   unrelated), and assigns three of them to you.
3. **See it in Jira**: open `PAY-1` and the *Precedent* panel; filter the board by label
   `decision-conflict`; edit a work item to add "store it in MongoDB" and watch the label appear.
4. **Try Rovo**: open Rovo chat, pick the **Precedent** agent and ask *"What have we decided about order
   status?"*. On the Confluence page *Platform sync: November 2026*, ask it to *"Capture the decisions on this page"*;
   it proposes three rules, tests each on an example, and records the ones you confirm. Then ask it to check
   *"Add a GraphQL endpoint to the public merchant API"*.
5. **Optional, Teamwork Graph publishing**: admin.atlassian.com > Apps > Sites > your site > Connected apps >
   Precedent (Jira) > **Connections > Connect** (name the connection *Precedent*). Decisions then appear in Rovo
   Search within minutes: search *"can we store the cart in the browser"* and Rovo answers from DEC-3.
6. **Optional, MCP from Claude Code**: in the same Connected apps page enable **Expose tools to MCP-compatible apps**
   on every installation, then
   `claude mcp add --transport http precedent https://mcp.atlassian.com/forge/a98d10aa-4faa-4e3b-bd4a-7ead76e292bc`, run `/mcp`, sign in,
   and ask Claude Code to implement `PAY-1`.

## Evaluation

The verdict must be right on inputs nobody tuned for, so the matcher is measured on frozen held-out sets that are
committed before their first run ([app/eval](app/eval)).

Headline (run 5, blind, 40 cases written by a separate case writer that saw only the decision statements):

| Conflict precision | Conflict recall | All verdicts correct |
|---|---|---|
| **0.94** (95% CI 0.73-0.99) | **0.80** (95% CI 0.58-0.92) | **33/40** |

After a first external review we fixed verified bugs (false alarms on innocent look-alikes such as "log in
with email", slow negation on long text, negation leaking across sentences). Re-running the untouched blind set as a
regression check on the current matcher gives 35/40 (precision 0.94, recall 0.85; raw rows in
`app/eval/results-heldout-3.json`); it was not used for tuning, but it is no longer the first look at it, so the table
keeps the original blind number.

**End to end on pages nobody tuned for.** A second kind of test measures the whole chain: an independent author
writes meeting notes and ADRs for teams we have never seen plus 36 paraphrased tickets per set (frozen before each run);
the Rovo agent captures the decisions in the real Confluence UI; tickets are checked against only those rules.

| Capture run (unseen pages) | Decisions captured | Precision / recall (conflicts and prefer-rule deviations) | Conflicts only |
|---|---|---|---|
| 1, first rule-writing guidance | 9 of 9 | 0.80 / 0.29 | - |
| 2, two-group triggers, specific cues, three-example self-test | 9 of 9 | 0.56 / 0.71 | 0.53 / 0.64 |
| 3, new set (observability, search, identity) | 9 of 9 | 0.56 / 0.64 | 0.50 / 0.43 |

Rovo's extraction is reliable (27 of 27 real decisions across the three runs, no open question taken for a decision; per-run notes in app/eval/NOTES.md). Rules written by a
model and matched on wording reach roughly 0.55 / 0.65 on paraphrased tickets (counting prefer-rule deviations), against 0.94 / 0.80 for curated rules.
That gap is why every captured rule is previewed on recent work, self-tested, approved by a person, and can be
dismissed per work item ("Not a conflict" counts against the rule).

How we got there, honestly: a first developer-written set (precision 0.91, recall 0.62) exposed three general bugs. A
second, blind set showed that single trigger phrases cap recall at 0.47, because many decisions are combinations
("personal data" near "logging"). That led to paired-term rules (`log|analytics + email|address`), measured on a third
blind set that has not been used for tuning. Every run, with commits and the remaining misses, is in
[app/eval/NOTES.md](app/eval/NOTES.md).
Unit tests: `cd app && npm test`. Evaluation: `node eval/run.js eval/heldout.json`.

## Limitations

- Matching is lexical by design (predictable, explainable, testable). Blind recall is 0.80: indirect phrasings
  ("refresh the order each minute"), code-only descriptions and vendor names missing from a rule are not flagged.
  Better rules are the remedy, not a hidden model.
- Calls from external MCP clients may lack per-user Atlassian consent. The app then reads a work item as the app only
  after Jira confirms the caller can view it, and *check-my-work* falls back from Teamwork Graph to a
  permission-filtered Jira search and says so.
- Teamwork Graph has no custom "Decision" type yet; decisions are published as Documents, visible to everyone in
  the workspace. Decisions captured from read-restricted Confluence pages are therefore enforced in the app but never
  published. Inside the app, every Jira user can see every decision.
- "Conflict findings" count each work item, plan or diff once per decision it went against; "corrected" counts
  flagged work items that later passed without a dismissal. They measure detections and fixes seen by the app, not
  avoided incidents.
- The commit guard is a workflow check for cooperative coding agents, not a security boundary: an agent with shell
  access could bypass any local hook. Server-side enforcement would need a Bitbucket merge check (not built).
- Demo owners are fictional names; after demo setup their *Ask owner* mentions go to the admin who ran the setup.

## Repository

| Path | Contents |
|---|---|
| `app/manifest.yml` | Forge modules: work item panel and context (`jira:issuePanel`, `jira:issueContext`), global page, Rovo agent, actions, `rovo:skill`, `rovo:mcp`, `graph:connector`, product trigger |
| `app/src/domain/` | Matcher, text processing, seeded decisions, demo content (pure, unit-tested) |
| `app/src/` | Storage, Jira/Confluence access, actions, Teamwork Graph read and connector, triggers, resolvers |
| `app/src/frontend/` | UI Kit screens: work item panel and Decision Register |
| `app/skills/decision-check/` | Reusable Rovo skill |
| `skills/precedent/` | Open-source SKILL.md for MCP coding agents |
| `app/eval/` | Frozen held-out sets, runner, results and notes |

## License

MIT
