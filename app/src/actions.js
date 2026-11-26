// Rovo actions. The same functions are exposed to external AI clients through the rovo:mcp module.
import { checkText, searchDecisions, summarize } from './domain/matcher.js';
import { checkDiff, diffFingerprint } from './domain/diff.js';
import { listDecisions, getDecision, createDecision, recordEvent, textHash } from './store.js';
import { getWorkItem, getPage, isSiteAdmin, resolveOwnerAccount, pageIsRestricted } from './atlassian.js';
import { syncOne } from './connector.js';
import { checkMyWork, checkMyTeam } from './graph.js';
import { visibleDecisions, withoutRuleText, modeFor } from './visibility.js';

export function actorFrom(context, payload) {
  // Identity only from the platform context, never from model-supplied payload fields.
  const accountId = context?.accountId ?? context?.principal?.accountId ?? null;
  return { accountId };
}

function splitList(v) {
  if (!v) return [];
  return String(v)
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function headline(result, subject) {
  if (result.verdict === 'conflict') {
    const c = result.conflicts[0];
    const more = result.conflicts.length > 1 ? ` (+${result.conflicts.length - 1} more)` : '';
    return `CONFLICT: ${subject} goes against ${c.decision.id} "${c.decision.title}"${more}. Evidence: "${c.evidence[0].quote.match}".`;
  }
  if (result.truncated) return `INCOMPLETE: only the first 50,000 characters of ${subject} were checked and no conflict was found there. Check the rest separately.`;
  if (result.verdict === 'related') return `NO CONFLICT, but related decisions exist: ${[...result.related, ...result.compliant].map((r) => r.decision.id).join(', ')}.`;
  return `CLEAR: no recorded decision applies to ${subject} (${result.decisionsChecked} decisions checked).`;
}

function compact(result, subject) {
  const ev = (e) => `${e.quote.before}[${e.quote.match}]${e.quote.after}`;
  return {
    headline: headline(result, subject),
    verdict: result.verdict === 'conflict' || !result.truncated ? result.verdict : 'incomplete',
    truncated: result.truncated || undefined,
    conflicts: result.conflicts.map((c) => ({ ...c.decision, evidence: c.evidence.map(ev) })),
    related: result.related.map((r) => ({ id: r.decision.id, title: r.decision.title, statement: r.decision.statement, note: r.note })),
    compliant: result.compliant.map((r) => ({ id: r.decision.id, title: r.decision.title, note: r.note })),
    decisionsChecked: result.decisionsChecked,
    guidance:
      result.truncated && result.verdict !== 'conflict'
        ? 'The text was too long to check fully. Check the remaining part before relying on this result.'
        : result.verdict === 'conflict'
        ? 'Do not proceed as planned. Change the approach to comply with the decision, or ask the decision owner to supersede it. Cite the decision id.'
        : 'No recorded decision blocks this. Mention related decisions if relevant.',
  };
}

// check-plan: any text (a coding agent's plan, a draft ticket, a design note).
export async function checkPlan(payload, context) {
  const text = String(payload?.text || '').trim();
  if (text.length < 5) return { error: 'Provide the plan or ticket text to check in "text".' };
  const decisions = await visibleDecisions(modeFor(context, payload));
  const result = checkText(text, decisions, { paths: splitList(payload?.paths), project: payload?.project || undefined });
  await recordEvent({ type: 'check', source: 'plan', verdict: result.verdict, conflicts: result.conflicts.map((c) => c.decision.id), textHash: textHash(text), actor: actorFrom(context, payload).accountId });
  return compact(result, 'this plan');
}

// check-diff: a unified diff (git diff --cached, a pull request) from a coding agent. Only added lines count; each
// file is checked with its own path, and evidence points at file:line.
export async function checkDiffAction(payload, context) {
  const diff = String(payload?.diff || '');
  if (diff.trim().length < 5) return { error: 'Provide the output of `git diff` (or `git diff --cached`) in "diff".' };
  const r = checkDiff(diff, await visibleDecisions(modeFor(context, payload)), { project: payload?.project || undefined, intent: payload?.intent ? String(payload.intent).slice(0, 5000) : undefined });
  await recordEvent({ type: 'check', source: 'diff', verdict: r.verdict, conflicts: [...new Set([...r.conflicts, ...r.intentConflicts].map((c) => c.decision.id))], textHash: textHash(diff), actor: actorFrom(context, payload).accountId });
  const first = r.conflicts[0];
  const intentFirst = r.intentConflicts[0];
  return {
    headline: r.truncated && !first && !intentFirst
      ? 'INCOMPLETE: the diff was too long to check fully and no conflict was found in the part that was checked.'
      : first
      ? `CONFLICT: this change goes against ${first.decision.id} "${first.decision.title}" at ${first.evidence[0].file || 'line'}:${first.evidence[0].line}${first.evidence[0].kind === 'removed' ? ' (removed line)' : ''}.`
      : intentFirst
        ? `CONFLICT: the stated intent goes against ${intentFirst.decision.id} "${intentFirst.decision.title}".`
      : r.verdict === 'related'
        ? 'NO CONFLICT: the change touches recorded decisions but appears to comply.'
        : `CLEAR: no recorded decision applies to the ${r.linesChecked} added lines in ${r.filesChecked} files.`,
    verdict: r.verdict,
    conflicts: r.conflicts.map((c) => ({ ...c.decision, evidence: c.evidence.map((e) => `${e.file || 'snippet'}:${e.line}${e.kind === 'removed' ? ' (removed line)' : ''}  ${e.code}`) })),
    intentConflicts: r.intentConflicts.map((c) => ({ id: c.decision.id, title: c.decision.title, evidence: c.evidence })),
    compliant: r.compliant.map((d) => ({ id: d.id, title: d.title })),
    filesChecked: r.filesChecked,
    linesChecked: r.linesChecked,
    // The commit guard accepts this receipt only for the exact staged diff, and never for a conflict.
    // Never a passing receipt for a scan that did not see the whole diff.
    receipt: `${diffFingerprint(diff)}:${r.truncated ? 'incomplete' : r.verdict}`,
    truncated: r.truncated ? 'The diff was longer than 400,000 characters; only the first part was checked. Check large changes file by file.' : undefined,
    guidance: r.truncated && !first && !intentFirst
      ? 'Check the change in smaller parts (for example file by file) before committing.'
      : first || intentFirst
      ? 'Do not commit this change. Rewrite the flagged lines to comply with the decision, or ask its owner to supersede it. Cite the decision id and file:line.'
      : 'No recorded decision blocks this change.',
  };
}

// check-work-item: a Jira work item by key (defaults to the item the user is viewing).
export async function checkWorkItem(payload, context) {
  const key = String(payload?.issueKey || payload?.context?.jira?.issueKey || '').trim().toUpperCase();
  if (!key) return { error: 'Provide a work item key such as PP-7, or open the work item first.' };
  const item = await getWorkItem(key, 'user-or-app', actorFrom(context, payload).accountId);
  if (!item.ok) return { error: item.error };
  const decisions = await visibleDecisions(modeFor(context, payload));
  const result = checkText(item.text, decisions, { project: item.project });
  await recordEvent({ type: 'check', source: 'work-item', workItem: key, verdict: result.verdict, conflicts: result.conflicts.map((c) => c.decision.id), textHash: textHash(item.text), actor: actorFrom(context, payload).accountId });
  return { workItem: { key: item.key, summary: item.summary, status: item.status }, ...compact(result, key) };
}

export async function searchDecisionsAction(payload, context) {
  const query = String(payload?.query || '').trim();
  const decisions = await visibleDecisions(modeFor(context, payload));
  if (!query) {
    return { decisions: decisions.filter((d) => d.status === 'active').map(summarize), note: 'All active decisions.' };
  }
  const results = searchDecisions(query, decisions, { includeInactive: payload?.includeInactive === true });
  return { query, results: results.map((r) => ({ ...r.decision, score: r.score })), note: results.length ? undefined : 'No recorded decision matches. It may never have been decided; consider recording one.' };
}

export async function getDecisionAction(payload, context) {
  const raw = await getDecision(String(payload?.id || '').trim());
  if (!raw) return { error: `No decision with id "${payload?.id}". Use search-decisions to find ids.` };
  const [d] = (await visibleDecisions(modeFor(context, payload), [raw])).map(withoutRuleText);
  return { ...summarize(d), rationale: d.rationale, subject: d.subject, triggers: d.triggers, exceptions: d.exceptions, scope: d.scope, supersedes: d.supersedes || null };
}

export async function recordDecisionAction(payload, context) {
  const page = payload?.context?.confluence?.contentId;
  const actor = actorFrom(context, payload);
  if (payload?.supersedes && !(await isSiteAdmin())) {
    return { error: `Only a site admin can supersede ${payload.supersedes} from an agent. Record the new decision without "supersedes", or supersede it in the Decision Register.` };
  }
  // Whitelist what a model may set; owner account ids and scopes are never taken from model input.
  const pick = ['title', 'statement', 'ruleKind', 'triggers', 'exceptions', 'rationale', 'subject', 'ownerName', 'sourceTitle', 'supersedes'];
  const input = Object.fromEntries(pick.filter((k) => typeof payload?.[k] === 'string').map((k) => [k, payload[k]]));
  // The model only supplies a name; the account link comes from an exact, unique match on this site.
  const owner = input.ownerName ? await resolveOwnerAccount(input.ownerName).catch(() => null) : null;
  if (owner) input.ownerAccountId = owner.accountId;
  // Link the decision to the page it was captured from, so the panel and Rovo Search can open the source.
  const src = page ? await getPage(page).catch(() => null) : null;
  // External agents (MCP) only propose: a person approves in the Decision Register before the rule is enforced.
  // In Rovo the user already approved the call in Rovo's own review step.
  // Rovo calls carry the agent id in the platform-provided payload context; external MCP clients do not.
  const viaMcp = !payload?.context?.agentId;
  // A decision captured from a restricted page is enforced but never published to Teamwork Graph.
  const restricted = page ? await pageIsRestricted(page) : false;
  const res = await createDecision(
    { ...input, sourceKind: page ? 'confluence' : 'manual', sourceId: page || null, sourceUrl: src?.ok ? src.url : null, sourceTitle: input.sourceTitle || (src?.ok ? src.title : undefined), restricted },
    actor,
    { proposed: viaMcp },
  );
  if (!res.ok) return { error: 'Not recorded: ' + res.errors.join('; '), hint: 'Fix the fields and call again.' };
  await syncOne(res.decision.id, res.decision.supersedes);
  const message = viaMcp
    ? `Proposed ${res.decision.id}. A person approves it in Jira (Apps > Decision Register) before new work is checked against it.`
    : `Recorded ${res.decision.id}. New work that matches its triggers will now be flagged.`;
  return { recorded: summarize(res.decision), triggers: res.decision.triggers, message,
    owner: res.decision.owner.accountId
      ? 'The owner is linked to a site user, so "Ask owner" will notify them.'
      : 'The owner name did not match exactly one user on this site, so "Ask owner" will name them without a notification. An admin can set the owner in the Decision Register.',
  };
}

// check-my-work: Teamwork Graph tells us what is assigned to the user across all spaces; each item is checked.
export async function checkMyWorkAction(payload, context) {
  const actor = actorFrom(context, payload);
  const cloudId = payload?.context?.cloudId || context?.cloudId || null;
  const r = await checkMyWork(actor.accountId, cloudId);
  if (r.error) return r;
  return {
    headline: r.items.length ? `${r.conflicts} of ${r.items.length} work items assigned to you conflict with a recorded decision.` : r.note,
    ...r,
  };
}

// check-my-team: Teamwork Graph from the user to their teams, members and assigned work; conflicts first, with linked
// pull requests escalated.
export async function checkMyTeamAction(payload, context) {
  const r = await checkMyTeam(actorFrom(context, payload).accountId, payload?.context?.cloudId || context?.cloudId || null);
  if (r.error) return { error: r.error };
  return {
    headline: r.teams.length ? `${r.conflicts} of ${r.items.length} open work items across your teams conflict with a recorded decision.` : r.note,
    teams: r.teams,
    items: r.items.filter((i) => i.verdict !== 'clear').slice(0, 25),
  };
}

// get-page-text: lets the Rovo agent read a Confluence page to propose decisions.
export async function getPageText(payload) {
  const pageId = String(payload?.pageId || payload?.context?.confluence?.contentId || '').trim();
  if (!pageId) return { error: 'Provide a Confluence page id, or open the page first.' };
  const page = await getPage(pageId);
  if (!page.ok) return { error: page.error };
  return { id: page.id, title: page.title, url: page.url, text: page.text.slice(0, 20000), truncated: page.text.length > 20000 };
}
