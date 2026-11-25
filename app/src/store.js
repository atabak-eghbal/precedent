// Decision storage on Forge KVS (data stays on Atlassian; per installation).
import { kvs, WhereConditions } from '@forge/kvs';
import { SEED_DECISIONS } from './domain/seed.js';

const DEC_PREFIX = 'decision:';
const EVT_PREFIX = 'event:';
const SEQ_KEY = 'meta:decision-seq';
const SEEDED_KEY = 'meta:seeded-v1';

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

export async function listDecisions() {
  await ensureSeeded();
  const all = await listByPrefix(DEC_PREFIX);
  return all.sort((a, b) => Number(a.id.split('-')[1]) - Number(b.id.split('-')[1]));
}

export async function getDecision(id) {
  await ensureSeeded();
  return (await kvs.get(DEC_PREFIX + String(id).toUpperCase())) || null;
}

async function nextId() {
  const n = ((await kvs.get(SEQ_KEY)) || 0) + 1;
  await kvs.set(SEQ_KEY, n);
  return `DEC-${n}`;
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
  const title = String(input.title || '').trim();
  const statement = String(input.statement || '').trim();
  const ruleKind = String(input.ruleKind || 'forbid').toLowerCase();
  const triggers = cleanList(input.triggers);
  if (title.length < 4) errors.push('title is required (at least 4 characters)');
  if (statement.length < 10) errors.push('statement is required (at least 10 characters)');
  if (!['forbid', 'require', 'prefer'].includes(ruleKind)) errors.push('ruleKind must be forbid, require or prefer');
  if (triggers.length === 0) errors.push('at least one trigger phrase is required (a phrase that would indicate a violation)');
  if (triggers.some((t) => t.split(/[|+]/).some((x) => x.trim().length < 2))) errors.push('every trigger term must be at least 2 characters');
  return {
    errors,
    value: {
      title: title.slice(0, 120),
      statement: statement.slice(0, 1000),
      rationale: String(input.rationale || '').trim().slice(0, 1000),
      ruleKind,
      subject: String(input.subject || '').trim().slice(0, 80),
      triggers: triggers.slice(0, 20),
      exceptions: cleanList(input.exceptions).slice(0, 20),
      scope: {
        projects: cleanList(input.projects),
        paths: cleanList(input.paths),
      },
    },
  };
}

export async function createDecision(input, actor) {
  const { errors, value } = validateDecisionInput(input);
  if (errors.length) return { ok: false, errors };
  const id = await nextId();
  const now = new Date().toISOString();
  const decision = {
    id,
    ...value,
    owner: { accountId: input.ownerAccountId || actor?.accountId || null, displayName: input.ownerName || null },
    decidedAt: input.decidedAt || now.slice(0, 10),
    source: {
      kind: input.sourceKind || (input.sourceUrl ? 'confluence' : 'manual'),
      id: input.sourceId || null,
      url: input.sourceUrl || null,
      title: input.sourceTitle || null,
    },
    status: 'active',
    createdAt: now,
    createdBy: actor?.accountId || null,
  };
  if (input.supersedes) {
    const old = await getDecision(input.supersedes);
    if (old && old.status === 'active') {
      decision.supersedes = old.id;
      await kvs.set(DEC_PREFIX + old.id, { ...old, status: 'superseded', supersededBy: id, updatedAt: now });
      await recordEvent({ type: 'superseded', decisionId: old.id, by: id, actor: actor?.accountId || null });
    }
  }
  await kvs.set(DEC_PREFIX + id, decision);
  await recordEvent({ type: 'created', decisionId: id, actor: actor?.accountId || null });
  return { ok: true, decision };
}

export async function setStatus(id, status, actor) {
  const d = await getDecision(id);
  if (!d) return { ok: false, errors: [`${id} not found`] };
  if (!['active', 'revoked'].includes(status)) return { ok: false, errors: ['status must be active or revoked'] };
  const updated = { ...d, status, updatedAt: new Date().toISOString() };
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

export async function recordEvent(evt) {
  const at = new Date().toISOString();
  const key = `${EVT_PREFIX}${at}:${Math.random().toString(36).slice(2, 8)}`;
  await kvs.set(key, { ...evt, at });
}

export async function listEvents({ decisionId, workItem } = {}) {
  const all = await listByPrefix(EVT_PREFIX);
  return all
    .filter((e) => (!decisionId || e.decisionId === decisionId) && (!workItem || e.workItem === workItem))
    .sort((a, b) => (a.at < b.at ? 1 : -1));
}

export async function resetDemo() {
  const keys = [
    ...(await kvs.query().where('key', WhereConditions.beginsWith(DEC_PREFIX)).limit(100).getMany()).results.map((r) => r.key),
    ...(await kvs.query().where('key', WhereConditions.beginsWith(EVT_PREFIX)).limit(100).getMany()).results.map((r) => r.key),
  ];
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
