// Background checks: every created or edited work item is checked; conflicts are labelled so they show on boards
// and in JQL (labels = decision-conflict).
import { route } from '@forge/api';
import { as, getWorkItem } from './atlassian.js';
import { checkText } from './domain/matcher.js';
import { listDecisions, listEvents, recordEvent, refreshSeedRules } from './store.js';
import { setupDemo, getDemoState } from './demo.js';
import { syncAll, getConnection, indexStatus } from './connector.js';

const CONFLICT = 'decision-conflict';
const ACK = 'decision-acknowledged';
const PROP = 'decision-guardrails';

export async function checkAndLabel(issueKey) {
  const api = as('app');
  const item = await getWorkItem(issueKey, 'app');
  if (!item.ok) return { ok: false, error: item.error };
  const result = checkText(item.text, await listDecisions(), { project: item.project });
  const acks = new Set((await listEvents({ workItem: item.key })).filter((e) => e.type === 'acknowledged').map((e) => e.decisionId));
  const open = result.conflicts.filter((c) => !acks.has(c.decision.id)).map((c) => c.decision.id);
  const acknowledged = result.conflicts.filter((c) => acks.has(c.decision.id)).map((c) => c.decision.id);

  const want = new Set(item.labels.filter((l) => l !== CONFLICT && l !== ACK));
  if (open.length) want.add(CONFLICT);
  else if (acknowledged.length) want.add(ACK);
  const changed = want.size !== item.labels.length || [...want].some((l) => !item.labels.includes(l));
  if (changed) {
    await api.requestJira(route`/rest/api/3/issue/${item.key}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: { labels: [...want] } }),
    });
  }

  const prevRes = await api.requestJira(route`/rest/api/3/issue/${item.key}/properties/${PROP}`);
  const prev = prevRes.ok ? (await prevRes.json()).value : null;
  const summary = { verdict: result.verdict, open, acknowledged, checkedAt: new Date().toISOString() };
  if (!prev || prev.verdict !== summary.verdict || String(prev.open) !== String(open)) {
    await api.requestJira(route`/rest/api/3/issue/${item.key}/properties/${PROP}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(summary),
    });
    await recordEvent({ type: 'check', source: 'automatic', workItem: item.key, verdict: result.verdict, conflicts: open });
  }
  return { ok: true, key: item.key, ...summary, labelsChanged: changed };
}

export async function onIssueEvent(event) {
  const key = event?.issue?.key;
  if (!key) return;
  try {
    const r = await checkAndLabel(key);
    console.log('auto-check', JSON.stringify(r));
  } catch (e) {
    console.error('auto-check failed', key, String(e));
  }
}

// Development-only web trigger, so setup and checks can be driven from the terminal. Removed before release.
export async function devTrigger(request) {
  const q = request.queryParameters || {};
  const action = q.action?.[0];
  let out;
  try {
    if (action === 'setup-demo') out = await setupDemo({ mode: 'app', projectKey: q.project?.[0], accountId: q.lead?.[0], skipConfluence: q.skipConfluence?.[0] === '1', skipJira: q.skipJira?.[0] === '1' });
    else if (action === 'check') out = await checkAndLabel(q.key?.[0]);
    else if (action === 'state') out = await getDemoState();
    else if (action === 'graph-sync') out = await syncAll();
    else if (action === 'refresh-seed') out = { ...(await refreshSeedRules()), graph: await syncAll() };
    else if (action === 'assign') {
      const res = await as('app').requestJira(route`/rest/api/3/issue/${q.key?.[0]}/assignee`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: q.account?.[0] }),
      });
      out = { status: res.status };
    }
    else if (action === 'graph-status') out = { connection: await getConnection(), sample: await indexStatus(q.id?.[0] || 'DEC-3') };
    else if (action === 'create-test') {
      const res = await as('app').requestJira(route`/rest/api/3/issue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ fields: { project: { key: q.project?.[0] || 'PAY' }, issuetype: { name: 'Task' }, summary: q.summary?.[0] || 'Trigger test: store refunds in MongoDB' } }),
      });
      out = { status: res.status, body: await res.json() };
    }
    else if (action === 'check-all') {
      const s = await getDemoState();
      out = [];
      for (const w of Object.values(s?.workItems || {})) out.push({ expect: w.expect, ...(await checkAndLabel(w.key)) });
    } else out = { error: 'unknown action', actions: ['setup-demo', 'check', 'check-all', 'state'] };
  } catch (e) {
    out = { error: String(e.message || e) };
  }
  return { statusCode: 200, headers: { 'Content-Type': ['application/json'] }, body: JSON.stringify(out) };
}
