// Background checks: every created or edited work item is checked; conflicts are labelled so they show on boards
// and in JQL (labels = decision-conflict).
import { route } from '@forge/api';
import { as, getWorkItem, resolveOwnerAccount } from './atlassian.js';
import { checkText } from './domain/matcher.js';
import { listDecisions, listAcks, recordEvent, refreshSeedRules, updateFlags, clearFlags, resetDemo, textHash } from './store.js';
import { setupDemo, getDemoState, relinkSources, routeDemoOwners } from './demo.js';
import { syncAll, syncOne, getConnection, indexStatus, removeDocuments } from './connector.js';
import { previewRule } from './preview.js';

const CONFLICT = 'decision-conflict';
const ACK = 'decision-acknowledged';
const PROP = 'precedent';

export async function checkAndLabel(issueKey, { force = false } = {}) {
  const api = as('app');
  const item = await getWorkItem(issueKey, 'app');
  if (!item.ok) return { ok: false, error: item.error };
  const result = checkText(item.text, await listDecisions(), { project: item.project });
  const acks = new Set(Object.keys(await listAcks(item.key, item.text)));
  const open = result.conflicts.filter((c) => !acks.has(c.decision.id)).map((c) => c.decision.id);
  const acknowledged = result.conflicts.filter((c) => acks.has(c.decision.id)).map((c) => c.decision.id);

  // Add/remove only our own labels, so labels added by people in the meantime are never overwritten.
  const wantConflict = open.length > 0;
  // A dismissed false alarm leaves no label; a real conflict the team proceeds with is labelled "acknowledged".
  const ackKinds = await listAcks(item.key, item.text);
  const wantAck = !wantConflict && acknowledged.some((id) => ackKinds[id]?.kind !== 'false-positive');
  const ops = [];
  if (wantConflict !== item.labels.includes(CONFLICT)) ops.push(wantConflict ? { add: CONFLICT } : { remove: CONFLICT });
  if (wantAck !== item.labels.includes(ACK)) ops.push(wantAck ? { add: ACK } : { remove: ACK });
  const changed = ops.length > 0;
  if (changed) {
    const res = await api.requestJira(route`/rest/api/3/issue/${item.key}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ update: { labels: ops } }),
    });
    if (!res.ok) console.error('label update failed', item.key, res.status);
  }

  const prevRes = await api.requestJira(route`/rest/api/3/issue/${item.key}/properties/${PROP}`);
  const prev = prevRes.ok ? (await prevRes.json()).value : null;
  const summary = { verdict: result.verdict, open, acknowledged, checkedAt: new Date().toISOString() };
  if (force || !prev || prev.verdict !== summary.verdict || String(prev.open) !== String(open)) {
    await api.requestJira(route`/rest/api/3/issue/${item.key}/properties/${PROP}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(summary),
    });
    await recordEvent({ type: 'check', source: 'automatic', workItem: item.key, verdict: result.verdict, conflicts: open, textHash: textHash(item.text) });
  }
  // Keep each decision's list of flagged work items current, and republish the decisions whose list changed.
  try {
    const decisions = await listDecisions();
    const moved = await updateFlags(item.key, open, decisions.map((d) => d.id));
    if (moved.length) await syncOne(...moved);
  } catch (e) {
    console.error('flag update failed', String(e));
  }
  return { ok: true, key: item.key, ...summary, labelsChanged: changed };
}

const WATCHED = new Set(['summary', 'description', 'labels']);

export async function onIssueEvent(event) {
  const key = event?.issue?.key;
  if (!key) return;
  // On updates, only re-check when the text (or our labels) changed: bulk status or assignee edits cost nothing.
  const items = event?.changelog?.items;
  if (event?.eventType === 'avi:jira:updated:issue' && Array.isArray(items) && !items.some((i) => WATCHED.has(String(i.field).toLowerCase()))) return;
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
  // Disabled unless DEV_TRIGGER_KEY is set for the environment and supplied; removed from the manifest before release.
  if (!process.env.DEV_TRIGGER_KEY || q.devkey?.[0] !== process.env.DEV_TRIGGER_KEY) return { statusCode: 404, headers: {}, body: '' };
  const action = q.action?.[0];
  let out;
  try {
    if (action === 'setup-demo') out = await setupDemo({ mode: 'app', budgetMs: Number(q.budget?.[0]) || 15000, projectKey: q.project?.[0], accountId: q.lead?.[0], skipConfluence: q.skipConfluence?.[0] === '1', skipJira: q.skipJira?.[0] === '1' });
    else if (action === 'check') out = await checkAndLabel(q.key?.[0]);
    else if (action === 'state') out = await getDemoState();
    else if (action === 'graph-sync') out = await syncAll();
    else if (action === 'preview') out = await previewRule({ triggers: q.triggers?.[0], exceptions: q.exceptions?.[0] }, { mode: 'app' });
    else if (action === 'refresh-seed') out = { ...(await refreshSeedRules()), graph: await syncAll() };
    else if (action === 'assign') {
      const res = await as('app').requestJira(route`/rest/api/3/issue/${q.key?.[0]}/assignee`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: q.account?.[0] }),
      });
      out = { status: res.status };
    }
    else if (action === 'reset-demo') out = await fullReset();
    else if (action === 'restricted') out = { restricted: await (await import('./atlassian.js')).pageIsRestricted(q.page?.[0]) };
    else if (action === 'set-restricted') out = await (await import('./store.js')).saveDecisionPatch(q.id?.[0], { restricted: q.value?.[0] === '1' }).then((d) => ({ id: d?.id, restricted: d?.restricted }));
    else if (action === 'set-summary') {
      const res = await as('app').requestJira(route`/rest/api/3/issue/${q.key?.[0]}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { summary: q.summary?.[0] } }) });
      out = { status: res.status };
    } else if (action === 'approve') out = await (await import('./store.js')).setStatus(q.id?.[0], 'active', { accountId: 'dev' }).then((r) => ({ ok: r.ok, id: r.decision?.id, status: r.decision?.status, errors: r.errors }));
    else if (action === 'check-text') {
      const r = checkText(String(q.text?.[0] || ''), await listDecisions(), {});
      out = { verdict: r.verdict, conflicts: r.conflicts.map((c) => c.decision.id), deviations: r.related.filter((x) => x.evidence?.length).map((x) => x.decision.id), compliant: r.compliant.map((c) => c.decision.id) };
    } else if (action === 'decisions') out = (await listDecisions()).map((d) => ({ id: d.id, title: d.title, status: d.status, source: d.source?.title, triggers: d.triggers, exceptions: d.exceptions, ruleKind: d.ruleKind }));
    else if (action === 'team-trace') out = await (await import('@forge/kvs')).kvs.get('meta:team-trace');
    else if (action === 'stats') out = await (await import('./store.js')).decisionStats();
    else if (action === 'rebuild-flags') {
      // Rebuild flagged-work lists from the work items that carry a Precedent label (drops deleted items).
      await clearFlags();
      const res = await as('app').requestJira(route`/rest/api/3/search/jql`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ jql: 'labels in ("decision-conflict", "decision-acknowledged")', fields: ['summary'], maxResults: 100 }),
      });
      const keys = res.ok ? ((await res.json()).issues || []).map((i) => i.key) : [];
      for (const k of keys) await checkAndLabel(k);
      out = { rechecked: keys, graph: await syncAll() };
    } else if (action === 'resolve-owner') {
      // Dev check of exact-name owner linking; reports only booleans, never names.
      let name = q.name?.[0];
      if (q.self?.[0]) {
        const u = await as('app').requestJira(route`/rest/api/3/user?accountId=${q.self[0]}`);
        name = u.ok ? (await u.json()).displayName : null;
      }
      const hit = await resolveOwnerAccount(name);
      out = { matched: !!hit, sameAccount: !!hit && hit.accountId === q.self?.[0] };
    } else if (action === 'graph-status') out = { connection: await getConnection(), sample: await indexStatus(q.id?.[0] || 'DEC-3') };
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

// Restores the demo decision set: removes other decisions from Rovo Search, republishes the set, and re-checks the
// work items that carry a Precedent label (logged afresh, so the Register's numbers restart from real checks).
export async function fullReset() {
  const before = (await listDecisions()).map((d) => d.id);
  const r = await resetDemo();
  await relinkSources().catch(() => {});
  const owner = (await getDemoState())?.ownerAccountId;
  if (owner) await routeDemoOwners(owner).catch(() => {});
  const kept = new Set((await listDecisions()).map((d) => d.id));
  await removeDocuments(before.filter((id) => !kept.has(id)));
  const res = await as('app').requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jql: 'labels in ("decision-conflict", "decision-acknowledged") ORDER BY updated DESC', fields: ['summary'], maxResults: 30 }),
  });
  const keys = res.ok ? ((await res.json()).issues || []).map((i) => i.key) : [];
  for (let i = 0; i < keys.length; i += 10) await Promise.all(keys.slice(i, i + 10).map((k) => checkAndLabel(k, { force: true }).catch(() => {})));
  const graph = await syncAll().catch((e) => ({ ok: false, error: String(e) }));
  return { ...r, rechecked: keys.length, graph };
}

// jira:issueContext status: a lozenge next to the work item's fields ("1 conflict", "acknowledged", "clear"), so the
// verdict is visible without scrolling to the panel.
export async function contextStatus(payload) {
  try {
    const key = payload?.extension?.issue?.key || payload?.issue?.key || payload?.context?.extension?.issue?.key;
    if (!key) return { status: { type: 'lozenge', value: { label: 'Precedent', type: 'default' } } };
    const item = await getWorkItem(key, 'app');
    if (!item.ok) return { status: { type: 'lozenge', value: { label: 'not checked', type: 'default' } } };
    const result = checkText(item.text, await listDecisions(), { project: item.project });
    const ackMap = await listAcks(item.key, item.text);
    const acks = new Set(Object.keys(ackMap));
    const open = result.conflicts.filter((c) => !acks.has(c.decision.id));
    const value = open.length
      ? { label: `conflict · ${open.map((c) => c.decision.id).join(', ')}`, type: 'removed' }
      : result.conflicts.length
        ? result.conflicts.every((c) => acks.has(c.decision.id)) && Object.values(ackMap).every((a) => a.kind === 'false-positive')
          ? { label: 'dismissed', type: 'default' }
          : { label: 'proceeding', type: 'moved' }
        : result.compliant.length
          ? { label: 'appears to comply', type: 'success' } // it mentions a decision's topic and passes its compliance cues
          : result.verdict === 'related'
            ? { label: 'related', type: 'inprogress' }
            : { label: 'no conflict', type: 'default' };
    return { status: { type: 'lozenge', value } };
  } catch (e) {
    console.error('context status failed', String(e));
    return { status: { type: 'lozenge', value: { label: 'Precedent', type: 'default' } } };
  }
}

// Confluence byline on a decision's source page: "Guards DEC-3 · 4 caught", or an invitation to capture.
export async function bylineStatus(payload) {
  try {
    const pageId = String(payload?.extension?.content?.id || payload?.content?.id || payload?.context?.extension?.content?.id || '');
    const { pageDecisions } = await import('./store.js');
    const r = await pageDecisions(pageId);
    if (!r.decisions.length) return { title: 'Precedent', tooltip: 'No decisions recorded from this page yet. Ask the Precedent agent to capture them.' };
    const ids = r.decisions.map((d) => d.id).join(', ');
    return { title: `Guards ${ids}${r.caught ? ` · ${r.caught} caught` : ''}`, tooltip: 'Decisions recorded from this page, enforced on new work' };
  } catch (e) {
    console.error('byline status failed', String(e));
    return { title: 'Precedent' };
  }
}

// Daily: re-check read restrictions of decisions captured from Confluence (a page restricted later is withdrawn from
// Teamwork Graph) and republish the decision set, which also repairs any sync that failed during the day.
export async function dailyRecheck() {
  const { pageIsRestricted } = await import('./atlassian.js');
  const { saveDecisionPatch } = await import('./store.js');
  let changed = 0;
  for (const d of await listDecisions()) {
    if (d.source?.kind !== 'confluence' || !d.source?.id || d.demo) continue;
    const restricted = await pageIsRestricted(d.source.id);
    if (restricted !== (d.restricted === true)) {
      await saveDecisionPatch(d.id, { restricted });
      changed++;
    }
  }
  const graph = await syncAll().catch((e) => ({ ok: false, error: String(e) }));
  console.log('daily recheck', JSON.stringify({ changed, graph }).slice(0, 300));
  return { changed, graph };
}
