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
    if (r.conflicts.length) matches.push({ key: i.key, summary: i.fields?.summary, evidence: r.conflicts[0].evidence[0]?.quote });
    else if (r.compliant.length) compliant++;
  }
  return { scanned: issues.length, days, matches, compliant };
}

export async function previewRuleAction(payload) {
  const r = await previewRule({ triggers: payload?.triggers, exceptions: payload?.exceptions, ruleKind: payload?.ruleKind || 'forbid' });
  if (r.error) return r;
  return {
    headline: `This rule would have flagged ${r.matches.length} of ${r.scanned} work items updated in the last ${r.days} days.`,
    matches: r.matches.slice(0, 10).map((m) => ({ key: m.key, summary: m.summary, evidence: m.evidence ? `${m.evidence.before}[${m.evidence.match}]${m.evidence.after}` : null })),
    compliantMentions: r.compliant,
  };
}
