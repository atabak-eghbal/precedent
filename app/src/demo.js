// One-click demo workspace: a Confluence space with the decision source pages, a meeting page to capture from, and a
// Jira space with work items. Idempotent: re-running skips what exists.
import { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { as } from './atlassian.js';
import { listDecisions, saveDecisionPatch, recordEvent, loadDemoDecisions } from './store.js';
import { sourcePages, CAPTURE_PAGE, DEMO_WORK_ITEMS, DEMO_PROJECT, DEMO_SPACE } from './domain/demo-content.js';

const DEMO_KEY = 'meta:demo';

async function json(res) {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { raw: text.slice(0, 300) };
  }
}

function errText(body) {
  return body?.errorMessages?.join('; ') || (body?.errors && JSON.stringify(body.errors)) || body?.message || body?.raw || '';
}

async function ensureSpace(api, log) {
  let res = await api.requestConfluence(route`/wiki/api/v2/spaces?keys=${DEMO_SPACE.key}`);
  let body = await json(res);
  if (res.ok && body.results?.length) {
    log.push(`Confluence space ${DEMO_SPACE.key} exists`);
    return body.results[0];
  }
  res = await api.requestConfluence(route`/wiki/rest/api/space`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ key: DEMO_SPACE.key, name: DEMO_SPACE.name, description: { plain: { value: 'Demo space created by Precedent.', representation: 'plain' } } }),
  });
  body = await json(res);
  if (!res.ok) throw new Error(`Could not create Confluence space (HTTP ${res.status}) ${errText(body)}`);
  log.push(`Created Confluence space ${DEMO_SPACE.key}`);
  res = await api.requestConfluence(route`/wiki/api/v2/spaces?keys=${DEMO_SPACE.key}`);
  body = await json(res);
  return body.results?.[0] || { id: String(body.id), key: DEMO_SPACE.key };
}

async function ensurePage(api, spaceId, page, log) {
  let res = await api.requestConfluence(route`/wiki/api/v2/spaces/${spaceId}/pages?title=${page.title}&limit=1`);
  let body = await json(res);
  if (res.ok && body.results?.length) return { ...body.results[0], existed: true };
  res = await api.requestConfluence(route`/wiki/api/v2/pages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ spaceId, status: 'current', title: page.title, body: { representation: 'storage', value: page.body } }),
  });
  body = await json(res);
  if (!res.ok) throw new Error(`Could not create page "${page.title}" (HTTP ${res.status}) ${errText(body)}`);
  log.push(`Created page "${page.title}"`);
  return body;
}

const pageUrl = (p) => (p?._links?.base && p?._links?.webui ? p._links.base + p._links.webui : p?._links?.webui ? `/wiki${p._links.webui}` : null);

async function ensureProject(api, projectKey, leadAccountId, log) {
  let res = await api.requestJira(route`/rest/api/3/project/${projectKey}`);
  if (res.ok) {
    log.push(`Jira space ${projectKey} exists`);
    return json(res);
  }
  if (!leadAccountId) throw new Error(`Jira space ${projectKey} does not exist and no user is available to lead a new one.`);
  res = await api.requestJira(route`/rest/api/3/project`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      key: projectKey,
      name: `${DEMO_PROJECT.name.replace(' (demo)', '')} (demo ${projectKey})`,
      projectTypeKey: 'software',
      projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-simplified-kanban-classic',
      leadAccountId,
      assigneeType: 'UNASSIGNED',
    }),
  });
  const body = await json(res);
  if (!res.ok) throw new Error(`Could not create Jira space ${projectKey} (HTTP ${res.status}) ${errText(body)}`);
  log.push(`Created Jira space ${projectKey}`);
  return body;
}

async function taskTypeId(api, projectKey) {
  const res = await api.requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`);
  const body = await json(res);
  const types = body.issueTypes || body.values || [];
  const pick = types.find((t) => t.name === 'Task') || types.find((t) => !t.subtask && t.name !== 'Epic') || types[0];
  if (!pick) throw new Error(`No usable work type in ${projectKey} (HTTP ${res.status}) ${errText(body)}`);
  return pick.id;
}

// Links demo decisions to the source pages demo setup created (also after a reset re-seeds the decisions).
// Demo owners are fictional people; their "Ask owner" mentions go to the admin who set up the demo, so the
// notification really arrives. Only seeded demo decisions without a real owner account are changed.
export async function routeDemoOwners(accountId) {
  if (!accountId) return { routed: 0 };
  const state = (await getDemoState()) || {};
  let routed = 0;
  for (const d of await listDecisions()) {
    if (!d.demo || d.owner?.accountId) continue;
    await saveDecisionPatch(d.id, { owner: { ...d.owner, accountId, demoRouted: true } });
    routed++;
  }
  await kvs.set(DEMO_KEY, { ...state, ownerAccountId: accountId });
  return { routed };
}

export async function relinkSources() {
  const state = await getDemoState();
  if (!state?.pages) return { linked: 0 };
  const decisions = await listDecisions();
  let linked = 0;
  for (const p of sourcePages()) {
    const page = state.pages[p.title];
    if (!page?.id) continue;
    for (const id of p.decisionIds) {
      const d = decisions.find((x) => x.id === id);
      if (d?.demo && (d.source?.id !== page.id || d.source?.url !== page.url)) {
        await saveDecisionPatch(id, { source: { ...d.source, kind: 'confluence', id: page.id, url: page.url } });
        linked++;
      }
    }
  }
  return { linked };
}

export async function getDemoState() {
  return (await kvs.get(DEMO_KEY)) || null;
}

export async function patchDemoState(patch) {
  await kvs.set(DEMO_KEY, { ...((await getDemoState()) || {}), ...patch });
}

/**
 * @param {{mode: 'user'|'app', projectKey?: string, accountId?: string, skipConfluence?: boolean, skipJira?: boolean}} opts
 */
export async function setupDemo(opts = {}) {
  const api = as(opts.mode || 'user');
  const projectKey = (opts.projectKey || DEMO_PROJECT.key).toUpperCase();
  const state = (await getDemoState()) || { pages: {}, workItems: {} };
  state.pages = state.pages || {};
  state.workItems = state.workItems || {};
  const log = [];
  const problems = [];
  // Time budget per call: the UI calls again until done, so no single call nears the 25 s resolver limit.
  const deadline = Date.now() + (opts.budgetMs || 15000);
  const outOfTime = () => Date.now() > deadline;
  let more = false;
  // The demo decisions are loaded here, on request, and only into an empty register.
  const seeded = await loadDemoDecisions();
  if (seeded.loaded) log.push('Loaded the nine demo decisions');
  else if (!state.updatedAt) log.push(`Demo decisions not loaded: ${seeded.reason} Remove your decisions or use a separate site to see the full demo.`);

  if (!opts.skipConfluence) {
    try {
      const space = await ensureSpace(api, log);
      state.space = { id: space.id, key: space.key || DEMO_SPACE.key };
      const decisions = await listDecisions();
      for (const p of sourcePages()) {
        if (state.pages[p.title]?.id) continue;
        if (outOfTime()) {
          more = true;
          break;
        }
        const page = await ensurePage(api, space.id, p, log);
        state.pages[p.title] = { id: page.id, url: pageUrl(page) };
        for (const id of p.decisionIds) {
          const d = decisions.find((x) => x.id === id);
          if (d?.demo && d.source?.id !== page.id) await saveDecisionPatch(id, { source: { ...d.source, id: page.id, url: pageUrl(page) } });
        }
      }
      if (!more) {
        await kvs.set(DEMO_KEY, state);
        await relinkSources();
        if (opts.accountId) await routeDemoOwners(opts.accountId);
      }
      if (!more && !state.pages[CAPTURE_PAGE.title]?.id) {
        const cap = await ensurePage(api, space.id, CAPTURE_PAGE, log);
        state.pages[CAPTURE_PAGE.title] = { id: cap.id, url: pageUrl(cap), capture: true };
      }
    } catch (e) {
      // Confluence is optional: on a Jira-only site the demo still runs, without the source pages.
      log.push(`Skipped the Confluence source pages: ${String(e.message || e)}`);
    }
  }

  if (!opts.skipJira && !more) {
    try {
      await ensureProject(api, projectKey, opts.accountId, log);
      state.projectKey = projectKey;
      const typeId = await taskTypeId(api, projectKey);
      for (const w of DEMO_WORK_ITEMS) {
        if (state.workItems[w.ref]?.projectKey === projectKey) continue;
        if (outOfTime()) {
          more = true;
          break;
        }
        // Reuse an item with the same summary from an earlier run, so setup never duplicates work items.
        const found = await api.requestJira(route`/rest/api/3/search/jql`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ jql: `project = "${projectKey}" AND summary ~ "\\"${w.summary.replace(/"/g, '')}\\""`, fields: ['summary'], maxResults: 10 }),
        });
        const existing = found.ok ? ((await json(found)).issues || []).find((i) => i.fields?.summary === w.summary) : null;
        if (existing) {
          state.workItems[w.ref] = { key: existing.key, projectKey, expect: w.expect };
          log.push(`Found ${existing.key} ${w.summary}`);
          continue;
        }
        const res = await api.requestJira(route`/rest/api/3/issue`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ fields: { project: { key: projectKey }, issuetype: { id: typeId }, summary: w.summary, description: w.adf, ...(w.assignToRunner && opts.accountId ? { assignee: { accountId: opts.accountId } } : {}) } }),
        });
        const body = await json(res);
        if (!res.ok) throw new Error(`Could not create work item "${w.summary}" (HTTP ${res.status}) ${errText(body)}`);
        state.workItems[w.ref] = { key: body.key, projectKey, expect: w.expect };
        log.push(`Created ${body.key} ${w.summary}`);
      }
    } catch (e) {
      problems.push(String(e.message || e));
    }
  }

  state.updatedAt = new Date().toISOString();
  state.status = problems.length ? 'failed' : more ? 'running' : 'done';
  state.progress = [...(more ? state.progress || [] : []), ...log].slice(-30);
  state.problems = problems;
  await kvs.set(DEMO_KEY, state);
  if (!more || problems.length) await recordEvent({ type: 'demo-setup', ok: problems.length === 0, actor: opts.accountId || null });
  return { ok: problems.length === 0, more, log, problems, state };
}
