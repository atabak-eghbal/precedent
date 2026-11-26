// Dry-run a proposed rule over recent Jira work before recording it: what would it have flagged?
import { route } from '@forge/api';
import { checkText } from './domain/matcher.js';
import { validateDecisionInput } from './store.js';
import { adfToText, as } from './atlassian.js';

export async function previewRule(input, { days = 90, max = 100, mode = 'user' } = {}) {
  const { errors, value } = validateDecisionInput({ title: input.title || 'Proposed rule', statement: input.statement || 'Proposed rule preview', ...input });
  if (errors.length) return { error: errors.join('; ') };
  const res = await as(mode).requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jql: `updated >= -${Number(days) || 90}d ORDER BY updated DESC`, fields: ['summary', 'description', 'project'], maxResults: max }),
  });
  if (!res.ok) return { error: `Could not search recent work items (HTTP ${res.status})` };
  const issues = (await res.json()).issues || [];
  const temp = { id: 'PROPOSED', status: 'active', ...value };
  const matches = [];
  let compliant = 0;
  for (const i of issues) {
    const text = [i.fields?.summary, adfToText(i.fields?.description)].filter(Boolean).join('\n');
    const r = checkText(text, [temp], { project: i.fields?.project?.key });
    const hit = r.conflicts[0] || r.related.find((x) => x.evidence?.length && !x.reminder);
    if (hit) matches.push({ key: i.key, summary: i.fields?.summary, evidence: hit.evidence[0]?.quote });
    else if (r.compliant.length) compliant++;
  }
  return { scanned: issues.length, days, matches, compliant };
}

// Checks one sentence against the proposed rule alone; used by agents to test their own proposals.
export function selfTest(input, text) {
  const { errors, value } = validateDecisionInput({ title: 'Proposed rule', statement: 'Proposed rule preview', ...input });
  if (errors.length || !text) return null;
  const r = checkText(String(text).slice(0, 2000), [{ id: 'PROPOSED', status: 'active', ...value }], {});
  // A "prefer" rule never blocks; a deviation it reports counts as flagged.
  const deviates = r.related.some((x) => x.evidence?.length && !x.reminder);
  return r.conflicts.length || deviates ? 'flagged' : r.compliant.length ? 'treated as compliant' : 'not flagged';
}

export async function previewRuleAction(payload) {
  const rule = { triggers: payload?.triggers, exceptions: payload?.exceptions, ruleKind: payload?.ruleKind || 'forbid' };
  const r = await previewRule(rule);
  if (r.error) return r;
  const out = {
    headline: `This rule would have flagged ${r.matches.length} of ${r.scanned} work items updated in the last ${r.days} days.`,
    matches: r.matches.slice(0, 10).map((m) => ({ key: m.key, summary: m.summary, evidence: m.evidence ? `${m.evidence.before}[${m.evidence.match}]${m.evidence.after}` : null })),
    compliantMentions: r.compliant,
  };
  const bads = [payload?.violatingExample, payload?.violatingExample2, payload?.violatingExample3].map((t) => selfTest(rule, t));
  const good = selfTest(rule, payload?.compliantExample);
  const badLabel = (b) => (b === 'flagged' ? 'PASS: flagged' : `FAIL: ${b}; widen the triggers or remove a compliance cue it contains`);
  if (bads.some(Boolean) || good) {
    out.selfTest = {
      violatingExamples: bads.map((b) => (b ? badLabel(b) : 'not given')),
      compliantExample: good ? (good === 'flagged' ? 'FAIL: flagged; add a compliance cue or narrow the triggers' : `PASS: ${good}`) : 'not given',
    };
  }
  return out;
}
