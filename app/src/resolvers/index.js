import Resolver from '@forge/resolver';
import { checkText } from '../domain/matcher.js';
import { listDecisions, getDecision, createDecision, setStatus, recordEvent, listEvents, resetDemo, recordAck, listAcks, decisionStats, getFlags, pageDecisions, removeDemoDecisions } from '../store.js';
import { getWorkItem, addComment, isSiteAdmin } from '../atlassian.js';
import { getDemoState, setupDemo, patchDemoState } from '../demo.js';
import { checkAndLabel, fullReset } from '../triggers.js';
import { syncOne, syncAll, getConnection, rememberSiteUrl, indexStatus, removeDocuments } from '../connector.js';
import api, { route } from '@forge/api';
import { checkMyWork, checkMyTeam, teammateIds } from '../graph.js';
import { previewRule } from '../preview.js';
import { visibleDecisions, redact, withoutRuleText } from '../visibility.js';

const resolver = new Resolver();

// Results sent to the browser never carry raw rule text (a redacted decision's triggers would reveal its content).
const forUi = (result) => {
  const clean = (list) => (list || []).map((x) => ({ ...x, evidence: (x.evidence || []).map(({ trigger, ...e }) => e) }));
  return { ...result, conflicts: clean(result.conflicts), related: clean(result.related), compliant: clean(result.compliant) };
};
const define = (name, fn) =>
  resolver.define(name, async (req) => {
    rememberSiteUrl(req.context.siteUrl).catch(() => {});
    return fn(req);
  });
const actor = (req) => ({ accountId: req.context.accountId });
// The panel's own context decides which work item is acted on; a key sent from the browser is never trusted.
const issueKeyOf = (req) => req.context.extension?.issue?.key || null;

define('checkIssue', async (req) => {
  const key = issueKeyOf(req);
  if (!key) return { error: 'No work item in context.' };
  const item = await getWorkItem(key);
  if (!item.ok) return { error: item.error };
  const decisions = await visibleDecisions('user');
  const result = checkText(item.text, decisions, { project: item.project });
  const acknowledged = await listAcks(key, item.text);
  return { item: { key: item.key, summary: item.summary }, result: forUi(result), acknowledged, siteUrl: req.context.siteUrl || null };
});

define('checkText', async (req) => {
  const text = String(req.payload?.text || '');
  if (text.trim().length < 5) return { error: 'Type at least a few words to check.' };
  const decisions = await visibleDecisions('user');
  return { result: forUi(checkText(text, decisions, {})) };
});

define('acknowledge', async (req) => {
  const { decisionId, reason } = req.payload || {};
  const kind = req.payload?.kind === 'false-positive' ? 'false-positive' : 'proceed';
  const key = issueKeyOf(req);
  const why = String(reason || '').trim() || (kind === 'false-positive' ? 'Not a conflict' : '');
  if (why.length < 5) return { ok: false, error: 'Give a short reason (at least 5 characters).' };
  if (!key) return { ok: false, error: 'Open a work item first.' };
  if (!(await getDecision(decisionId))) return { ok: false, error: 'Decision not found.' };
  const item = await getWorkItem(key);
  if (!item.ok) return { ok: false, error: 'You cannot view this work item.' };
  await recordAck(key, decisionId, why.slice(0, 500), req.context.accountId, kind, item.text);
  await checkAndLabel(key).catch(() => {}); // swap the conflict label for "acknowledged" now, not on the next edit
  return { ok: true };
});

define('askOwner', async (req) => {
  const { decisionId } = req.payload || {};
  const key = issueKeyOf(req);
  const d = await getDecision(decisionId);
  if (!d) return { ok: false, error: 'Decision not found.' };
  const mention = d.owner?.accountId
    ? [{ type: 'mention', attrs: { id: d.owner.accountId } }]
    : [{ type: 'text', text: d.owner?.displayName || 'Decision owner', marks: [{ type: 'strong' }] }];
  const res = await addComment(key, [
    [
      ...mention,
      { type: 'text', text: d.owner?.demoRouted ? ` (standing in for demo owner ${d.owner.displayName})` : '' },
      // A comment is visible to everyone who can see the work item: never copy a restricted decision's wording into it.
      { type: 'text', text: d.restricted ? `: this work item may go against ${d.id}, a decision recorded from a restricted page. Should it proceed, change approach, or should ${d.id} be superseded?` : `: this work item may go against ${d.id} "${d.title}". Should it proceed, change approach, or should ${d.id} be superseded?` },
    ].filter((n) => n.type !== 'text' || n.text),
    ...(d.restricted ? [] : [[{ type: 'text', text: `Decision: ${d.statement}`, marks: [{ type: 'em' }] }]]),
    [{ type: 'text', text: 'Posted by Precedent.' }],
  ]);
  if (res.ok) await recordEvent({ type: 'asked-owner', decisionId: d.id, workItem: key, actor: req.context.accountId });
  return res.ok ? { ok: true } : { ok: false, error: `Could not add the comment (HTTP ${res.status}).` };
});

define('pageDecisions', async (req) => pageDecisions(req.context.extension?.content?.id));

define('listDecisions', async () => ({ decisions: (await visibleDecisions('user')).map(withoutRuleText), stats: await decisionStats() }));

define('getDecisionDetail', async (req) => {
  const raw = await getDecision(req.payload?.id);
  if (!raw) return { error: 'Not found' };
  const [d] = (await visibleDecisions('user', [raw])).map(withoutRuleText);
  return { decision: d, events: (await listEvents({ decisionId: d.id })).slice(0, 50) };
});

define('createDecision', async (req) => {
  const admin = await isSiteAdmin();
  if (req.payload?.supersedes && !admin) return { ok: false, errors: ['Only a site admin can supersede a decision.'] };
  // Anyone can record a decision; a site admin approves it before work is checked against it.
  const r = await createDecision(req.payload || {}, actor(req), { proposed: !admin });
  if (r.ok) {
    await syncOne(r.decision.id, r.decision.supersedes);
    // A supersede changes what existing work is judged against: re-check the old decision's flagged items and recent work.
    if (r.decision.supersedes) {
      await relabelKeys(await getFlags(r.decision.supersedes));
      await relabelRecent();
    }
  }
  return r;
});

// After a decision changes status, re-check work items that carry a Precedent label so labels never go stale.
async function relabelRecent(max = 50) {
  try {
    const res = await api.asApp().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ jql: 'updated >= -90d AND statusCategory != Done ORDER BY updated DESC', fields: ['summary'], maxResults: max }),
    });
    if (res.ok) await relabelKeys(((await res.json()).issues || []).map((i) => i.key));
  } catch (e) {
    console.error('recent relabel failed', String(e));
  }
}

async function relabelKeys(keys) {
  for (let i = 0; i < keys.length; i += 10) await Promise.all(keys.slice(i, i + 10).map((k) => checkAndLabel(k).catch(() => {})));
}

async function relabelFlagged(max = 30) {
  try {
    const res = await api.asApp().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ jql: 'labels in ("decision-conflict", "decision-acknowledged") ORDER BY updated DESC', fields: ['summary'], maxResults: max }),
    });
    if (!res.ok) return;
    const keys = ((await res.json()).issues || []).map((i) => i.key);
    for (let i = 0; i < keys.length; i += 10) await Promise.all(keys.slice(i, i + 10).map((k) => checkAndLabel(k).catch(() => {})));
  } catch (e) {
    console.error('relabel failed', String(e));
  }
}

const adminOnly = async () => ((await isSiteAdmin()) ? null : { ok: false, errors: ['Only a site admin can do this.'], error: 'Only a site admin can do this.' });

define('whoami', async () => ({ admin: await isSiteAdmin() }));

define('setStatus', async (req) => {
  const denied = await adminOnly();
  if (denied) return denied;
  const r = await setStatus(req.payload?.id, req.payload?.status, actor(req));
  if (r.ok) {
    await syncOne(r.decision.id, r.decision.supersedes);
    // Revoke: only the items this decision flags can change. Approve/reactivate: re-check recent work so the rule
    // applies to existing items now, not on their next edit.
    if (r.decision.status === 'revoked') await relabelKeys(await getFlags(r.decision.id));
    else await relabelRecent();
  }
  return r;
});

define('previewRule', async (req) => previewRule(req.payload || {}));

define('myWork', async (req) => checkMyWork(req.context.accountId, req.context.cloudId));

define('myTeam', async (req) => checkMyTeam(req.context.accountId, req.context.cloudId));

define('graphStatus', async () => {
  const conn = await getConnection();
  return { connected: Boolean(conn), connection: conn ? { name: conn.name, connectedAt: conn.connectedAt, lastSync: conn.lastSync, lastAccepted: conn.lastAccepted } : null, sample: conn ? await indexStatus('DEC-3') : null };
});

define('graphSync', async () => (await adminOnly()) || syncAll());

// Acknowledgement reasons are written about specific work items; only site admins see them in the log.
define('activity', async () => {
  const events = (await listEvents()).slice(0, 100);
  if (await isSiteAdmin()) return { events };
  return { events: events.map(({ reason, ...e }) => (reason ? { ...e, reasonHidden: true } : e)) };
});

define('resetDemo', async () => {
  const denied = await adminOnly();
  if (denied) return denied;
  return fullReset();
});

define('removeDemoDecisions', async () => {
  const denied = await adminOnly();
  if (denied) return denied;
  const r = await removeDemoDecisions();
  await removeDocuments(r.removed);
  await relabelFlagged();
  return r;
});

define('demoState', async () => ({ state: await getDemoState() }));

// Demo setup runs in time-boxed steps; the Register calls 'setupDemo' again while `more` is true.
// After the pages and work items exist, three finishing steps run one per call, each well inside the 25 s limit.
define('setupDemo', async (req) => {
  const denied = await adminOnly();
  if (denied) return denied;
  const st = await getDemoState();
  if (st?.status === 'done' && FINISH_STEPS.includes(st.finish)) return finishDemo(st, req.context.accountId);
  const r = await setupDemo({ mode: 'app', projectKey: req.payload?.projectKey, accountId: req.context.accountId, budgetMs: 15000 });
  if (!r.more && r.ok) {
    await patchDemoState({ finish: FINISH_STEPS[0] });
    return { ok: true, more: true, problems: [], progress: r.log };
  }
  return { ok: r.ok, more: r.more, problems: r.problems, progress: r.log };
});

const FINISH_STEPS = ['team', 'check', 'graph'];

async function finishDemo(st, accountId) {
  const log = [];
  if (st.finish === 'team') {
    // Spread three demo conflicts across teammates found in Teamwork Graph, so "My team" shows the team picture.
    try {
      // People only: skip bot and integration accounts the team may contain.
      const mates = [];
      for (const id of await teammateIds(accountId, 8)) {
        const u = await api.asApp().requestJira(route`/rest/api/3/user?accountId=${id}`);
        const user = u.ok ? await u.json() : null;
        if (user?.accountType === 'atlassian' && user.active !== false && !/bot|automation|integration|service/i.test(user.displayName || '')) mates.push(id);
        if (mates.length >= 3) break;
      }
      const refs = ['retry', 'logging', 'wizard'];
      for (let i = 0; i < refs.length && mates.length; i++) {
        const w = st.workItems?.[refs[i]];
        if (!w) continue;
        const res = await api.asApp().requestJira(route`/rest/api/3/issue/${w.key}/assignee`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ accountId: mates[i % mates.length] }),
        });
        log.push(res.ok ? `Assigned ${w.key} to a teammate` : `Could not assign ${w.key} to a teammate (HTTP ${res.status})`);
      }
    } catch (e) {
      console.error('teammate assignment failed', String(e));
    }
  } else if (st.finish === 'check') {
    for (const w of Object.values(st.workItems || {})) {
      try {
        await checkAndLabel(w.key);
      } catch (e) {
        log.push(`Check of ${w.key} failed: ${e.message || e}`);
      }
    }
    log.push('Checked the demo work items');
  } else {
    const g = await syncAll();
    log.push(g.ok ? `Published ${g.accepted} decisions to Teamwork Graph` : `Teamwork Graph: ${g.skipped || g.error || 'some decisions were rejected'}`);
  }
  const next = FINISH_STEPS[FINISH_STEPS.indexOf(st.finish) + 1] || 'done';
  await patchDemoState({ finish: next, progress: [...(st.progress || []), ...log].slice(-30) });
  return { ok: true, more: next !== 'done', problems: [], progress: log };
}

export const handler = resolver.getDefinitions();
