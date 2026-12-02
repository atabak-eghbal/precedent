// Decision storage on Forge KVS (data stays on Atlassian; per installation).
import { kvs, WhereConditions } from '@forge/kvs';
import { SEED_DECISIONS } from './domain/seed.js';
import { tokenize } from './domain/text.js';

const DEC_PREFIX = 'decision:';
const EVT_PREFIX = 'event:';
const SEQ_KEY = 'meta:decision-seq';
const SEEDED_KEY = 'meta:seeded-v1';

async function keysByPrefix(prefix) {
  const out = [];
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    out.push(...page.results.map((r) => r.key));
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

async function listByPrefix(prefix) {
  const out = [];
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    out.push(...page.results.map((r) => r.value));
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

// Loads the demo decisions only on a site that has no decisions, so demo ids never collide with real ones.
export async function loadDemoDecisions() {
  const existing = await keysByPrefix(DEC_PREFIX);
  if (existing.length) return { loaded: false, reason: 'This site already has decisions; the demo set is only loaded on an empty register.' };
  await kvs.delete(SEEDED_KEY);
  await ensureSeeded();
  return { loaded: true };
}

export async function ensureSeeded() {
  if (await kvs.get(SEEDED_KEY)) return false;
  const now = new Date().toISOString();
  for (const d of SEED_DECISIONS) {
    await kvs.set(DEC_PREFIX + d.id, { ...d, demo: true, createdAt: now, createdBy: 'seed' });
  }
  await kvs.set(SEQ_KEY, SEED_DECISIONS.length);
  await kvs.set(SEEDED_KEY, { at: now });
  return true;
}

// No automatic seeding: a fresh install starts empty; Demo setup loads the demo set (loadDemoDecisions).
export async function listDecisions() {
  const all = await listByPrefix(DEC_PREFIX);
  return all.sort((a, b) => Number(a.id.split('-')[1]) - Number(b.id.split('-')[1]));
}

export async function getDecision(id) {
  return (await kvs.get(DEC_PREFIX + String(id).toUpperCase())) || null;
}

// Ids are claimed with FAIL_IF_EXISTS, so concurrent creates can never share or overwrite a DEC-n.
async function claimId(decision) {
  let n = ((await kvs.get(SEQ_KEY)) || 0) + 1;
  for (let attempt = 0; attempt < 20; attempt++, n++) {
    const id = `DEC-${n}`;
    try {
      await kvs.set(DEC_PREFIX + id, { ...decision, id }, { keyPolicy: 'FAIL_IF_EXISTS' });
      await kvs.set(SEQ_KEY, n);
      return id;
    } catch (e) {
      if (!/exist/i.test(String(e?.message || e?.code || ''))) throw e;
    }
  }
  throw new Error('Could not allocate a decision id');
}

function cleanList(v) {
  if (Array.isArray(v)) return v.map((s) => String(s).trim()).filter(Boolean);
  if (!v) return [];
  return String(v)
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function validateDecisionInput(input) {
  const errors = [];
  const str = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
  const title = str(input.title).trim();
  const statement = str(input.statement).trim();
  const ruleKind = (str(input.ruleKind) || 'forbid').toLowerCase();
  const triggers = cleanList(input.triggers);
  if (title.length < 4) errors.push('title is required (at least 4 characters)');
  if (statement.length < 10) errors.push('statement is required (at least 10 characters)');
  if (!['forbid', 'require', 'prefer'].includes(ruleKind)) errors.push('ruleKind must be forbid, require or prefer');
  if (triggers.length === 0) errors.push('at least one trigger phrase is required (a phrase that would indicate a violation)');
  if (triggers.some((t) => t.split(/[|+]/).some((x) => x.trim().length < 2))) errors.push('every trigger term must be at least 2 characters');
  // Each group needs a real word: "the|and" can never match, because common words are ignored.
  if (triggers.some((t) => t.split('+').some((g) => g.split('|').every((x) => tokenize(x).every((w) => w.stop)))))
    errors.push('every trigger group needs at least one specific word (common words such as "the" are ignored)');
  return {
    errors,
    value: {
      title: title.slice(0, 120),
      statement: statement.slice(0, 1000),
      rationale: String(input.rationale || '').trim().slice(0, 1000),
      ruleKind,
      subject: String(input.subject || input.title || '').trim().slice(0, 80),
      triggers: triggers.slice(0, 20),
      // Optional "applies to" topics: matching work gets a reminder, not a conflict.
      topics: cleanList(input.topics).filter((t) => t.split(/[|+]/).every((x) => x.trim().length >= 2)).slice(0, 10),
      // Cues are plain phrases; agents sometimes join them with | as in triggers.
      exceptions: cleanList(input.exceptions).flatMap((x) => x.split('|')).map((x) => x.trim()).filter(Boolean).slice(0, 20),
      scope: {
        projects: cleanList(input.projects),
        paths: cleanList(input.paths),
      },
    },
  };
}

const ACCOUNT_ID = /^[A-Za-z0-9:_-]{6,128}$/;

export async function createDecision(input, actor, options = {}) {
  const { errors, value } = validateDecisionInput(input);
  if (errors.length) return { ok: false, errors };
  const now = new Date().toISOString();
  const decision = {
    ...value,
    // An owner named by someone else is never linked to the recorder's account (Ask owner would notify the wrong person).
    owner: {
      accountId: (ACCOUNT_ID.test(String(input.ownerAccountId || '')) && input.ownerAccountId) || (input.ownerName ? null : actor?.accountId || null),
      displayName: String(input.ownerName || '').trim().slice(0, 80) || null,
    },
    decidedAt: input.decidedAt || now.slice(0, 10),
    source: {
      kind: input.sourceKind || (input.sourceUrl ? 'confluence' : 'manual'),
      id: input.sourceId || null,
      url: input.sourceUrl || null,
      title: input.sourceTitle || null,
    },
    // 'proposed' (set by our code for external agents and non-admin users, never by model input) waits for approval in the Register.
    status: options.proposed ? 'proposed' : 'active',
    restricted: input.restricted === true,
    createdAt: now,
    createdBy: actor?.accountId || null,
  };
  let old = null;
  if (input.supersedes) {
    old = await getDecision(input.supersedes);
    if (!old || old.status !== 'active') return { ok: false, errors: [`${input.supersedes} is not an active decision, so it cannot be superseded`] };
    decision.supersedes = old.id;
  }
  const id = await claimId(decision);
  decision.id = id;
  if (old && !options.proposed) {
    await kvs.set(DEC_PREFIX + old.id, { ...old, status: 'superseded', supersededBy: id, updatedAt: now });
    await recordEvent({ type: 'superseded', decisionId: old.id, by: id, actor: actor?.accountId || null });
  }
  await recordEvent({ type: 'created', decisionId: id, actor: actor?.accountId || null });
  return { ok: true, decision };
}

export async function setStatus(id, status, actor) {
  const d = await getDecision(id);
  if (!d) return { ok: false, errors: [`${id} not found`] };
  if (!['active', 'revoked'].includes(status)) return { ok: false, errors: ['status must be active or revoked'] };
  if (d.status === 'proposed' && status === 'active') {
    // Approving a proposal: it becomes enforced, and replaces the decision it supersedes, if that is still active.
    const now = new Date().toISOString();
    const approved = { ...d, status: 'active', approvedBy: actor?.accountId || null, updatedAt: now };
    await kvs.set(DEC_PREFIX + d.id, approved);
    const old = d.supersedes ? await getDecision(d.supersedes) : null;
    if (old?.status === 'active') {
      await kvs.set(DEC_PREFIX + old.id, { ...old, status: 'superseded', supersededBy: d.id, updatedAt: now });
      await recordEvent({ type: 'superseded', decisionId: old.id, by: d.id, actor: actor?.accountId || null });
    }
    await recordEvent({ type: 'approved', decisionId: d.id, actor: actor?.accountId || null });
    return { ok: true, decision: approved };
  }
  let patch = {};
  if (d.status === 'superseded') {
    // Reactivation is allowed once its successor is gone or revoked, so a bad supersede can be undone.
    const next = d.supersededBy ? await getDecision(d.supersededBy) : null;
    if (status !== 'active' || next?.status === 'active') return { ok: false, errors: [`${d.id} was superseded by ${d.supersededBy}; revoke ${d.supersededBy} first, or supersede it instead`] };
    patch = { supersededBy: null };
  }
  const updated = { ...d, ...patch, status, updatedAt: new Date().toISOString() };
  await kvs.set(DEC_PREFIX + d.id, updated);
  await recordEvent({ type: status === 'revoked' ? 'revoked' : 'reactivated', decisionId: d.id, actor: actor?.accountId || null });
  return { ok: true, decision: updated };
}

export async function saveDecisionPatch(id, patch) {
  const d = await getDecision(id);
  if (!d) return null;
  const updated = { ...d, ...patch, updatedAt: new Date().toISOString() };
  await kvs.set(DEC_PREFIX + d.id, updated);
  return updated;
}

const MAX_EVENTS = 500;

const FINDING_PREFIX = 'finding:'; // finding:DEC-3:item:PAY-1 / finding:DEC-3:text:<hash>
const ITEM_PREFIX = 'itemstate:'; // itemstate:PAY-1 -> latest { conflicts, textHash }

// The app's own record of a work item's latest check; null when this installation has never checked it.
export async function getItemState(workItem) {
  return (await kvs.get(`${ITEM_PREFIX}${workItem}`)) || null;
}

export async function recordEvent(evt) {
  const at = new Date().toISOString();
  const key = `${EVT_PREFIX}${at}:${Math.random().toString(36).slice(2, 8)}`;
  await kvs.set(key, { ...evt, at });
  // Durable findings: the activity log is pruned, the numbers in the Register are not.
  if (evt.type === 'check') {
    const subject = evt.workItem ? `item:${evt.workItem}` : `text:${evt.textHash || at}`;
    for (const id of evt.conflicts || []) {
      const fk = `${FINDING_PREFIX}${id}:${subject}`;
      const prev = await kvs.get(fk);
      await kvs.set(fk, { decisionId: id, subject, firstAt: prev?.firstAt || at, lastAt: at, textHash: evt.textHash || null });
    }
    if (evt.workItem) await kvs.set(`${ITEM_PREFIX}${evt.workItem}`, { conflicts: evt.conflicts || [], textHash: evt.textHash || null, at });
  }
  if (Math.random() < 0.05) await pruneEvents();
}

// Keep the activity log bounded: keys sort by timestamp, so drop the oldest beyond MAX_EVENTS.
export async function pruneEvents() {
  const keys = (await keysByPrefix(EVT_PREFIX)).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_EVENTS))) await kvs.delete(k);
}

// Acknowledgements are stored per work item, so checks never scan the whole activity log.
const ACK_PREFIX = 'ack:';
const FLAG_PREFIX = 'flags:'; // legacy: one array per decision (read-modify-write, could lose concurrent updates)
const ITEMFLAG_PREFIX = 'flag:'; // flag:DEC-3:PAY-1 -> { decisionId, workItem, at }: one key per flagged item
const MAX_FLAGS = 100;

// Moves a decision's legacy flag array to per-item keys (idempotent, so concurrent calls are safe).
async function migrateFlags(decisionId) {
  const legacy = await kvs.get(FLAG_PREFIX + decisionId);
  if (!Array.isArray(legacy)) return;
  const base = Date.now();
  for (let i = 0; i < legacy.length; i++) {
    const key = `${ITEMFLAG_PREFIX}${decisionId}:${legacy[i]}`;
    if (!(await kvs.get(key))) await kvs.set(key, { decisionId, workItem: legacy[i], at: new Date(base - i * 1000).toISOString() });
  }
  await kvs.delete(FLAG_PREFIX + decisionId);
}

// Which work items each decision currently flags (open conflicts), newest first. Published to Teamwork Graph as associations.
export async function getFlags(decisionId) {
  await migrateFlags(decisionId);
  const rows = await listByPrefix(`${ITEMFLAG_PREFIX}${decisionId}:`);
  return rows.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, MAX_FLAGS).map((r) => r.workItem);
}

// Records that `workItem` now conflicts with exactly `openIds`; returns the decision ids whose list changed.
// Each (decision, work item) pair is its own key, so checks of different work items never overwrite each other.
export async function updateFlags(workItem, openIds, allIds) {
  const changed = [];
  const open = new Set(openIds);
  for (const id of allIds) {
    await migrateFlags(id);
    const key = `${ITEMFLAG_PREFIX}${id}:${workItem}`;
    const has = Boolean(await kvs.get(key));
    if (open.has(id) === has) continue;
    if (open.has(id)) await kvs.set(key, { decisionId: id, workItem, at: new Date().toISOString() });
    else await kvs.delete(key);
    changed.push(id);
  }
  return changed;
}

// Removes every flag of one decision (legacy array and per-item keys).
async function deleteFlags(decisionId) {
  await kvs.delete(FLAG_PREFIX + decisionId);
  for (const k of await keysByPrefix(`${ITEMFLAG_PREFIX}${decisionId}:`)) await kvs.delete(k);
}

// kind 'proceed': the conflict is real but the team proceeds (logged reason). kind 'false-positive': the rule fired
// on work that does not go against the decision; counted in the decision's false-alarm rate.
// A short fingerprint of the work item text an acknowledgement was given for.
export function textHash(text) {
  let h = 2166136261;
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h.toString(36);
}

export async function recordAck(workItem, decisionId, reason, actor, kind = 'proceed', text = null) {
  const ack = { workItem, decisionId, reason, actor, kind, textHash: text == null ? null : textHash(text), at: new Date().toISOString() };
  await kvs.set(`${ACK_PREFIX}${workItem}:${decisionId}`, ack);
  await recordEvent({ type: kind === 'false-positive' ? 'false-positive' : 'acknowledged', decisionId, workItem, reason, actor });
  return ack;
}

// Per-decision numbers for the Register, counted once per thing checked (not per check run):
//   flagged    distinct work items, plans and diffs that went against the decision
//   corrected  flagged work items whose latest check no longer conflicts, without a dismissal or "proceed anyway"
//   proceeded  conflicts the team accepted with a logged reason
//   falsePositives  flags dismissed as "not a conflict"
export async function decisionStats() {
  const active = new Set((await listDecisions()).filter((d) => d.status === 'active').map((d) => d.id));
  const stats = {};
  const s = (id) => (stats[id] = stats[id] || { flagged: 0, corrected: 0, proceeded: 0, falsePositives: 0, askedOwner: 0, open: 0 });
  const acks = await listByPrefix(ACK_PREFIX);
  const excused = new Set(acks.map((a) => `${a.workItem}|${a.decisionId}`));
  for (const a of acks) s(a.decisionId)[a.kind === 'false-positive' ? 'falsePositives' : 'proceeded']++;
  const states = {};
  for (const f of await listByPrefix(FINDING_PREFIX)) {
    s(f.decisionId).flagged++;
    if (!f.subject.startsWith('item:')) continue;
    const key = f.subject.slice(5);
    const now = (states[key] ??= await kvs.get(`${ITEM_PREFIX}${key}`));
    // A correction: edited after it was flagged, decision still in force, latest check clean, not dismissed/proceeded.
    if (now && active.has(f.decisionId) && !now.conflicts.includes(f.decisionId) && f.textHash && now.textHash && now.textHash !== f.textHash && !excused.has(`${key}|${f.decisionId}`)) s(f.decisionId).corrected++;
  }
  const asked = new Set();
  for (const e of await listByPrefix(EVT_PREFIX)) if (e.type === 'asked-owner' && !asked.has(`${e.workItem}|${e.decisionId}`)) {
    asked.add(`${e.workItem}|${e.decisionId}`);
    s(e.decisionId).askedOwner++;
  }
  const open = {};
  for (const k of await keysByPrefix(FLAG_PREFIX)) open[k.slice(FLAG_PREFIX.length)] = ((await kvs.get(k)) || []).length;
  for (const f of await listByPrefix(ITEMFLAG_PREFIX)) open[f.decisionId] = (open[f.decisionId] || 0) + 1;
  for (const [id, n] of Object.entries(open)) if (n) s(id).open = n;
  return stats;
}

// With `text`, acknowledgements given for an earlier version of the work item no longer count: after a material
// edit the conflict comes back for review.
export async function listAcks(workItem, text = null) {
  const acks = await listByPrefix(`${ACK_PREFIX}${workItem}:`);
  const h = text == null ? null : textHash(text);
  return Object.fromEntries(acks.filter((a) => !h || a.textHash === h).map((a) => [a.decisionId, a]));
}

export async function listEvents({ decisionId, workItem } = {}) {
  const all = await listByPrefix(EVT_PREFIX);
  return all
    .filter((e) => (!decisionId || e.decisionId === decisionId) && (!workItem || e.workItem === workItem))
    .sort((a, b) => (a.at < b.at ? 1 : -1));
}

export async function resetDemo() {
  const keys = [DEC_PREFIX, EVT_PREFIX, ACK_PREFIX, FLAG_PREFIX, ITEMFLAG_PREFIX, FINDING_PREFIX, ITEM_PREFIX].length
    ? (await Promise.all([DEC_PREFIX, EVT_PREFIX, ACK_PREFIX, FLAG_PREFIX, ITEMFLAG_PREFIX, FINDING_PREFIX, ITEM_PREFIX].map((p) => keysByPrefix(p)))).flat()
    : [];
  for (const k of keys) await kvs.delete(k);
  await kvs.delete(SEEDED_KEY);
  await kvs.delete(SEQ_KEY);
  await ensureSeeded();
  return { ok: true, removed: keys.length };
}

// Migration: refresh triggers and compliance cues of seeded demo decisions from the current seed definitions,
// keeping status, source links and history.
export async function refreshSeedRules() {
  const updated = [];
  for (const s of SEED_DECISIONS) {
    const d = await kvs.get(DEC_PREFIX + s.id);
    if (!d || !d.demo) continue;
    if (JSON.stringify(d.triggers) === JSON.stringify(s.triggers) && JSON.stringify(d.exceptions) === JSON.stringify(s.exceptions)) continue;
    await kvs.set(DEC_PREFIX + s.id, { ...d, triggers: s.triggers, exceptions: s.exceptions, updatedAt: new Date().toISOString() });
    updated.push(s.id);
  }
  return { updated };
}

// Decisions recorded from one Confluence page, with how often they caught a conflict (for the page byline).
export async function pageDecisions(pageId) {
  if (!pageId) return { decisions: [], caught: 0 };
  const decisions = (await listDecisions()).filter((d) => String(d.source?.id || '') === String(pageId) && d.status !== 'revoked');
  if (!decisions.length) return { decisions: [], caught: 0 };
  const stats = await decisionStats();
  const flags = await Promise.all(decisions.map((d) => getFlags(d.id)));
  return {
    decisions: decisions.map((d, i) => ({ ...d, stats: stats[d.id] || {}, flagged: flags[i] })),
    caught: decisions.reduce((n, d) => n + (stats[d.id]?.flagged || 0), 0),
  };
}

// Clears every decision's flagged-work list (they are rebuilt as work items are checked).
export async function clearFlags() {
  for (const p of [FLAG_PREFIX, ITEMFLAG_PREFIX]) for (const k of await keysByPrefix(p)) await kvs.delete(k);
}

// Deletes the seeded demo decisions (real decisions stay); they are not re-seeded unless the demo set is reset.
export async function removeDemoDecisions() {
  const demo = (await listDecisions()).filter((d) => d.demo);
  for (const d of demo) {
    await kvs.delete(DEC_PREFIX + d.id);
    await deleteFlags(d.id);
  }
  await recordEvent({ type: 'demo-removed', count: demo.length });
  return { ok: true, removed: demo.map((d) => d.id) };
}
