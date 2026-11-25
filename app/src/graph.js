// Teamwork Graph read side: what is on a person's plate across every Jira space, checked against decisions.
import api, { route } from '@forge/api';
import { checkText } from './domain/matcher.js';
import { listDecisions } from './store.js';
import { adfToText } from './atlassian.js';

const ASSIGNED = `query guardrails_assignedWork($userId: ID!, $after: String) {
  atlassianUserAssignedJiraWorkItems(userId: $userId, first: 25, after: $after) {
    edges { node { __typename ... on JiraWorkItem { id } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

async function graphQuery(query, variables, operationName) {
  const res = await api.asUser().requestTeamworkGraph(query, variables, operationName);
  const body = await res.json();
  if (body.errors?.length) throw new Error(body.errors.map((e) => e.message).join('; '));
  return body.data;
}

// ari:cloud:jira:<cloudId>:issue/<issueId>
export function parseIssueAri(ari) {
  const m = /^ari:cloud:jira:([^:]+):issue\/(\d+)$/.exec(ari || '');
  return m ? { cloudId: m[1], issueId: m[2] } : null;
}

export async function assignedWorkItemIds(accountId, cloudId, max = 100) {
  const userId = `ari:cloud:identity::user/${accountId}`;
  const ids = [];
  let after = null;
  do {
    const data = await graphQuery(ASSIGNED, { userId, after }, 'guardrails_assignedWork');
    const conn = data?.atlassianUserAssignedJiraWorkItems;
    for (const e of conn?.edges || []) {
      const p = parseIssueAri(e.node?.id);
      if (p && (!cloudId || p.cloudId === cloudId)) ids.push(p.issueId);
    }
    after = conn?.pageInfo?.hasNextPage ? conn.pageInfo.endCursor : null;
  } while (after && ids.length < max);
  return ids.slice(0, max);
}

export async function checkMyWork(accountId, cloudId) {
  if (!accountId) return { error: 'No user context.' };
  const ids = await assignedWorkItemIds(accountId, cloudId);
  if (!ids.length) return { source: 'teamwork-graph', items: [], note: 'Teamwork Graph shows no Jira work items assigned to you.' };
  const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jql: `id in (${ids.join(',')}) ORDER BY updated DESC`, fields: ['summary', 'description', 'project', 'status'], maxResults: 100 }),
  });
  const body = await res.json();
  if (!res.ok) return { error: `Could not read work items (HTTP ${res.status})` };
  const decisions = await listDecisions();
  const items = (body.issues || []).map((i) => {
    const text = [i.fields?.summary, adfToText(i.fields?.description)].filter(Boolean).join('\n');
    const r = checkText(text, decisions, { project: i.fields?.project?.key });
    return {
      key: i.key,
      summary: i.fields?.summary,
      status: i.fields?.status?.name,
      verdict: r.verdict,
      conflicts: r.conflicts.map((c) => ({ id: c.decision.id, title: c.decision.title, evidence: c.evidence[0]?.quote.match })),
    };
  });
  items.sort((a, b) => (a.verdict === 'conflict' ? -1 : 0) - (b.verdict === 'conflict' ? -1 : 0));
  return { source: 'teamwork-graph', graphItems: ids.length, items, conflicts: items.filter((i) => i.verdict === 'conflict').length };
}
