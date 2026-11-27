// Background checks: every created or edited work item is checked; conflicts are labelled so they show on boards
// and in JQL (labels = decision-conflict).
import { route } from '@forge/api';
import { as, getWorkItem } from './atlassian.js';
import { checkText } from './domain/matcher.js';
import { listDecisions, listAcks, recordEvent, updateFlags, resetDemo, textHash, getItemState } from './store.js';
import { getDemoState, relinkSources, routeDemoOwners } from './demo.js';
import { syncAll, syncOne, removeDocuments } from './connector.js';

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
  // Issue properties outlive an uninstall, so also record when this installation's store has never seen the item.
  const known = await getItemState(item.key);
  if (force || !prev || !known || prev.verdict !== summary.verdict || String(prev.open) !== String(open)) {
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
