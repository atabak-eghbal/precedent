// Jira and Confluence calls. Interactive calls run as the user (their permissions apply); background triggers run
// as the app.
import api, { route } from '@forge/api';

export const as = (mode) => (mode === 'app' ? api.asApp() : api.asUser());

export function adfToText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text || '';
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

export async function getWorkItem(issueKey, mode = 'user') {
  const res = await as(mode)
    .requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,description,project,labels,components,status,assignee,reporter`);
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
