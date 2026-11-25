import Resolver from '@forge/resolver';
import { checkText } from '../domain/matcher.js';
import { listDecisions, getDecision, createDecision, setStatus, recordEvent, listEvents, resetDemo } from '../store.js';
import { getWorkItem, addComment } from '../atlassian.js';
import { setupDemo, getDemoState } from '../demo.js';
import { checkAndLabel } from '../triggers.js';
import { syncOne, syncAll, getConnection, rememberSiteUrl, indexStatus } from '../connector.js';
import { checkMyWork } from '../graph.js';

const resolver = new Resolver();
const define = (name, fn) =>
  resolver.define(name, async (req) => {
    rememberSiteUrl(req.context.siteUrl).catch(() => {});
    return fn(req);
  });
const actor = (req) => ({ accountId: req.context.accountId });
const issueKeyOf = (req) => req.payload?.issueKey || req.context.extension?.issue?.key;

define('checkIssue', async (req) => {
  const key = issueKeyOf(req);
  if (!key) return { error: 'No work item in context.' };
  const item = await getWorkItem(key);
  if (!item.ok) return { error: item.error };
  const decisions = await listDecisions();
  const result = checkText(item.text, decisions, { project: item.project });
  const events = await listEvents({ workItem: key });
  const acknowledged = {};
  for (const e of events) if (e.type === 'acknowledged' && !acknowledged[e.decisionId]) acknowledged[e.decisionId] = e;
  return { item: { key: item.key, summary: item.summary }, result, acknowledged, siteUrl: req.context.siteUrl || null };
});

define('checkText', async (req) => {
  const text = String(req.payload?.text || '');
  if (text.trim().length < 5) return { error: 'Type at least a few words to check.' };
  const decisions = await listDecisions();
  return { result: checkText(text, decisions, {}) };
});

define('acknowledge', async (req) => {
  const { decisionId, reason } = req.payload || {};
  const key = issueKeyOf(req);
  const why = String(reason || '').trim();
  if (why.length < 5) return { ok: false, error: 'Give a short reason (at least 5 characters).' };
  await recordEvent({ type: 'acknowledged', decisionId, workItem: key, reason: why.slice(0, 500), actor: req.context.accountId });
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
    [...mention, { type: 'text', text: `: this work item may go against ${d.id} "${d.title}". Should it proceed, change approach, or should ${d.id} be superseded?` }],
    [{ type: 'text', text: `Decision: ${d.statement}`, marks: [{ type: 'em' }] }],
    [{ type: 'text', text: 'Posted by Decision Guardrails.' }],
  ]);
  if (res.ok) await recordEvent({ type: 'asked-owner', decisionId: d.id, workItem: key, actor: req.context.accountId });
  return res.ok ? { ok: true } : { ok: false, error: `Could not add the comment (HTTP ${res.status}).` };
});

define('listDecisions', async () => ({ decisions: await listDecisions() }));

define('getDecisionDetail', async (req) => {
  const d = await getDecision(req.payload?.id);
  if (!d) return { error: 'Not found' };
  return { decision: d, events: (await listEvents({ decisionId: d.id })).slice(0, 50) };
});

define('createDecision', async (req) => {
  const r = await createDecision(req.payload || {}, actor(req));
  if (r.ok) await syncOne(r.decision.id, r.decision.supersedes);
  return r;
});

define('setStatus', async (req) => {
  const r = await setStatus(req.payload?.id, req.payload?.status, actor(req));
  if (r.ok) await syncOne(r.decision.id);
  return r;
});

define('myWork', async (req) => checkMyWork(req.context.accountId, req.context.cloudId));

define('graphStatus', async () => {
  const conn = await getConnection();
  return { connected: Boolean(conn), connection: conn ? { name: conn.name, connectedAt: conn.connectedAt, lastSync: conn.lastSync, lastAccepted: conn.lastAccepted } : null, sample: conn ? await indexStatus('DEC-3') : null };
});

define('graphSync', async () => syncAll());

define('activity', async () => ({ events: (await listEvents()).slice(0, 100) }));

define('resetDemo', async () => resetDemo());

define('demoState', async () => ({ state: await getDemoState() }));

define('setupDemo', async (req) => {
  const r = await setupDemo({ mode: 'user', projectKey: req.payload?.projectKey, accountId: req.context.accountId });
  for (const w of Object.values(r.state.workItems || {})) {
    try {
      await checkAndLabel(w.key);
    } catch (e) {
      r.problems.push(`Check of ${w.key} failed: ${e.message || e}`);
    }
  }
  r.graph = await syncAll();
  return r;
});

export const handler = resolver.getDefinitions();
