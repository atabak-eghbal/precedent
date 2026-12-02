// Teamwork Graph write side: every decision is published as a Document, so Rovo Search, Rovo Chat and other agents
// find "what we decided" org-wide. Requires an admin to connect the connector once (Connected apps > Connections).
import { graph } from '@forge/teamwork-graph';
import { kvs } from '@forge/kvs';
import { listDecisions, getDecision, getFlags } from './store.js';

const CONN_KEY = 'meta:graph-connection';
const SITE_KEY = 'meta:site-url';
const OBJECT_TYPE = 'atlassian:document';

export async function rememberSiteUrl(siteUrl) {
  if (siteUrl && (await kvs.get(SITE_KEY)) !== siteUrl) await kvs.set(SITE_KEY, siteUrl);
}

export async function getConnection() {
  return (await kvs.get(CONN_KEY)) || null;
}

// "local storage|indexeddb + token|cart" -> "local storage or indexeddb, together with token or cart"
const readableTrigger = (t) =>
  t
    .split('+')
    .map((g) => g.split('|').map((x) => x.trim()).filter(Boolean).join(' or '))
    .join(', together with ');

function docText(d, flagged = []) {
  return [
    `Decision ${d.id}: ${d.title}.`,
    d.statement,
    d.rationale ? `Why: ${d.rationale}` : null,
    `Status: ${d.status}${d.supersededBy ? ` (superseded by ${d.supersededBy})` : ''}${d.supersedes ? ` (supersedes ${d.supersedes})` : ''}. Rule: ${d.ruleKind}${d.subject ? `, ${d.subject}` : ''}.`,
    d.owner?.displayName ? `Owner: ${d.owner.displayName}.` : null,
    d.decidedAt ? `Decided: ${d.decidedAt}.` : null,
    d.source?.title ? `Source: ${d.source.title}.` : null,
    d.triggers?.length ? `Precedent flags new work that mentions: ${d.triggers.map(readableTrigger).join('; ')}.` : null,
    flagged.length ? `Work items that currently conflict with ${d.id}: ${flagged.join(', ')}.` : `No open work items conflict with ${d.id}.`,
  ]
    .filter(Boolean)
    .join('\n');
}

export function toDocument(d, siteUrl, flagged = []) {
  const created = d.createdAt || new Date().toISOString();
  const updated = d.updatedAt || created;
  const fallback = siteUrl ? `${siteUrl}/jira` : 'https://www.atlassian.com';
  return {
    schemaVersion: '2.0',
    id: `decision-${d.id}`,
    // Sync time, not edit time: a changed document format must replace what the graph already holds.
    updateSequenceNumber: Date.now(),
    displayName: `${d.id} · ${d.title}${d.status === 'active' ? '' : ` (${d.status})`}`,
    description: d.statement.slice(0, 250),
    url: d.source?.url && /^https?:/.test(d.source.url) ? d.source.url : fallback,
    createdAt: created,
    lastUpdatedAt: updated,
    permissions: [{ accessControls: [{ principals: [{ type: 'ATLASSIAN_WORKSPACE' }] }] }],
    // Links the decision to the Jira work items it currently flags, so the graph connects work to the decision.
    associations: { lastUpdatedAt: updated, set: [{ associationType: 'issueIdOrKeys', values: flagged.slice(0, 100) }] },
    'atlassian:document': {
      type: { category: 'DOCUMENT', mimeType: 'text/plain' },
      content: { mimeType: 'text/plain', text: docText(d, flagged) },
      labels: ['decision', d.status, d.ruleKind].filter(Boolean),
    },
  };
}

export async function syncDecisions(decisions) {
  const conn = await getConnection();
  if (!conn) return { ok: false, skipped: 'No Teamwork Graph connection yet (an admin connects it once in Connected apps).' };
  const siteUrl = await kvs.get(SITE_KEY);
  // Proposals from external agents wait for a person's approval before they appear in the graph.
  const live = decisions.filter((d) => d.status !== 'revoked' && d.status !== 'proposed' && !d.restricted);
  const flags = await Promise.all(live.map((d) => getFlags(d.id)));
  const objects = live.map((d, i) => toDocument(d, siteUrl, d.status === 'active' ? flags[i] : []));
  // Revoked decisions, and decisions from restricted pages, are removed from the graph.
  const revoked = decisions.filter((d) => d.status === 'revoked' || d.restricted).map((d) => `decision-${d.id}`);
  const out = { accepted: 0, rejected: [] };
  for (let i = 0; i < objects.length; i += 100) {
    const res = await graph.setObjects({ objects: objects.slice(i, i + 100), connectionId: conn.connectionId });
    if (!res.success) return { ok: false, error: res.error || 'setObjects failed', detail: JSON.stringify(res.originalError || res.results || {}).slice(0, 500) };
    out.accepted += res.results?.accepted?.length || 0;
    out.rejected.push(...(res.results?.rejected || []).map((r) => ({ id: r.key?.entityId, errors: r.errors?.map((e) => e.message) })));
  }
  if (revoked.length) await graph.deleteObjectsByExternalId({ objectType: OBJECT_TYPE, externalIds: revoked, connectionId: conn.connectionId });
  await kvs.set(CONN_KEY, { ...conn, lastSync: new Date().toISOString(), lastAccepted: out.accepted });
  return { ok: out.rejected.length === 0, ...out, removed: revoked.length };
}

export async function syncAll() {
  return syncDecisions(await listDecisions());
}

// Called after a decision changes; never fails the user's action.
export async function syncOne(...ids) {
  try {
    const ds = (await Promise.all(ids.filter(Boolean).map((id) => getDecision(id)))).filter(Boolean);
    return await syncDecisions(ds);
  } catch (e) {
    console.error('graph sync failed', String(e));
    return { ok: false, error: String(e) };
  }
}

// Removes decision documents from the graph (used when the demo set is reset).
export async function removeDocuments(ids) {
  const conn = await getConnection();
  if (!conn || !ids.length) return { removed: 0 };
  try {
    await graph.deleteObjectsByExternalId({ objectType: OBJECT_TYPE, externalIds: ids.map((id) => `decision-${id}`), connectionId: conn.connectionId });
    return { removed: ids.length };
  } catch (e) {
    console.error('graph delete failed', String(e));
    return { removed: 0, error: String(e) };
  }
}

export async function indexStatus(id) {
  const conn = await getConnection();
  if (!conn) return { status: 'NO_CONNECTION' };
  try {
    return await graph.getObjectIndexStatusByExternalId({ objectType: OBJECT_TYPE, externalId: `decision-${id}`, connectionId: conn.connectionId });
  } catch (e) {
    return { status: 'ERROR', error: String(e) };
  }
}

export async function onConnectionChange(request) {
  const { action, connectionId, name } = request || {};
  console.log('graph connection change', action, name);
  if (action === 'DELETED') {
    await kvs.delete(CONN_KEY);
    return;
  }
  if (connectionId) {
    await kvs.set(CONN_KEY, { connectionId, name: name || null, connectedAt: new Date().toISOString() });
    const r = await syncAll();
    console.log('graph initial sync', JSON.stringify(r).slice(0, 500));
  }
}
