// Jira and Confluence calls. Interactive calls run as the user (their permissions apply); background triggers run
// as the app.
import api, { route } from '@forge/api';

export const as = (mode) => (mode === 'app' ? api.asApp() : api.asUser());

export function adfToText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text || '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'mention') return node.attrs?.text || '';
  if (node.type === 'inlineCard') return node.attrs?.url || '';
  const inner = (node.content || []).map(adfToText).join(node.type === 'doc' ? '\n' : '');
  const block = ['paragraph', 'heading', 'listItem', 'blockquote', 'codeBlock', 'tableRow', 'panel', 'rule'];
  return block.includes(node.type) ? inner + '\n' : inner;
}

export function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|h[1-6]|li|tr|div|ac:task)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

// External MCP clients can lack the per-user consent that asUser() needs (a known Forge issue). Detect that case.
export function isConsentError(e) {
  return e?.name === 'NEEDS_AUTHENTICATION_ERR' || e?.status === 401 || /NEEDS_AUTHENTICATION/.test(String(e?.message || ''));
}

// Site admins (Jira ADMINISTER) may revoke decisions, reset demo data and run setup.
export async function isSiteAdmin() {
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
    if (!res.ok) return false;
    const body = await res.json();
    return Boolean(body.permissions?.ADMINISTER?.havePermission);
  } catch {
    return false;
  }
}

// True when the account may browse the work item (checked by the app, so no user consent is needed).
export async function userCanView(issueKey, accountId) {
  if (!accountId) return false;
  const res = await api.asApp().requestJira(route`/rest/api/3/user/viewissue/search?issueKey=${issueKey}&accountId=${accountId}&maxResults=1`);
  if (!res.ok) return false;
  const users = await res.json();
  return Array.isArray(users) && users.some((u) => u.accountId === accountId);
}

// Matches a typed owner name to a site user only when exactly one active person has that display name.
export async function resolveOwnerAccount(name) {
  const q = String(name || '').trim();
  if (q.length < 3) return null;
  const res = await api.asApp().requestJira(route`/rest/api/3/user/search?query=${q}&maxResults=10`);
  if (!res.ok) return null;
  const users = (await res.json()) || [];
  const hits = users.filter((u) => u.accountType === 'atlassian' && u.active !== false && String(u.displayName || '').toLowerCase() === q.toLowerCase());
  return hits.length === 1 ? { accountId: hits[0].accountId, displayName: hits[0].displayName } : null;
}

async function fetchWorkItem(issueKey, mode) {
  return as(mode).requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,description,project,labels,components,status,assignee,reporter`);
}

/**
 * mode 'user': as the user; 'app': as the app (background only);
 * 'user-or-app': as the user, falling back to the app only after verifying `accountId` can view the item.
 */
export async function getWorkItem(issueKey, mode = 'user', accountId = null) {
  let res;
  let via = mode === 'app' ? 'app' : 'user';
  try {
    res = await fetchWorkItem(issueKey, mode === 'app' ? 'app' : 'user');
    if (mode === 'user-or-app' && res.status === 401) throw Object.assign(new Error('401'), { status: 401 });
  } catch (e) {
    console.log('asUser read failed', JSON.stringify({ name: e?.name, code: e?.code, status: e?.status, message: String(e?.message || '').slice(0, 200) }));
    if (mode !== 'user-or-app' || !isConsentError(e)) throw e;
    if (!(await userCanView(issueKey, accountId))) return { ok: false, status: 404, error: `Could not read ${issueKey}: it does not exist or you do not have access.` };
    res = await fetchWorkItem(issueKey, 'app');
    via = 'app (permission-checked)';
  }
  if (!res.ok) return { ok: false, status: res.status, error: `Could not read ${issueKey} (HTTP ${res.status})` };
  const issue = await res.json();
  const f = issue.fields || {};
  const description = adfToText(f.description).trim();
  return {
    ok: true,
    key: issue.key,
    id: issue.id,
    summary: f.summary || '',
    description,
    text: [f.summary || '', description].filter(Boolean).join('\n'),
    project: f.project?.key || null,
    labels: f.labels || [],
    components: (f.components || []).map((c) => c.name),
    status: f.status?.name || null,
    via,
  };
}

export async function getPage(pageId) {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=storage`);
  if (!res.ok) return { ok: false, status: res.status, error: `Could not read page ${pageId} (HTTP ${res.status})` };
  const page = await res.json();
  const text = htmlToText(page.body?.storage?.value || '');
  return {
    ok: true,
    id: page.id,
    title: page.title,
    text,
    url: page._links?.webui ? `${page._links.base || ''}${page._links.webui}` : null,
  };
}

// True when the page (or an ancestor) has explicit read restrictions, so its content is not visible to everyone in
// the space. Unknown counts as restricted: a decision is only published org-wide when we know the page is open.
export async function pageIsRestricted(pageId) {
  const readRestricted = async (id) => {
    const res = await api.asApp().requestConfluence(route`/wiki/rest/api/content/${id}/restriction/byOperation/read?expand=restrictions.user,restrictions.group`);
    if (!res.ok) return true;
    const r = await res.json();
    return (r?.restrictions?.user?.results?.length || 0) + (r?.restrictions?.group?.results?.length || 0) > 0;
  };
  try {
    if (await readRestricted(pageId)) return true;
    // Read restrictions on a parent page also hide this one.
    let id = pageId;
    for (let depth = 0; depth < 25; depth++) {
      const res = await api.asApp().requestConfluence(route`/wiki/api/v2/pages/${id}`);
      if (!res.ok) return true;
      const page = await res.json();
      if (!page.parentId || page.parentType !== 'page') return false;
      id = page.parentId;
      if (await readRestricted(id)) return true;
    }
    return true; // could not reach the top of the page tree: assume restricted
  } catch {
    return true;
  }
}

export async function addComment(issueKey, paragraphs) {
  const body = {
    type: 'doc',
    version: 1,
    content: paragraphs.map((p) => ({ type: 'paragraph', content: p })),
  };
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ body }),
  });
  return { ok: res.ok, status: res.status };
}
