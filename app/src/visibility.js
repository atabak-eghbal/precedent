// What a viewer may see of decisions captured from read-restricted Confluence pages. The rule is still enforced (the
// matcher uses its triggers), but people who cannot open the source page see only that a restricted decision applies,
// its id, rule kind, owner and status. Over MCP the app cannot check the person's page access, so it always redacts.
import api, { route } from '@forge/api';
import { listDecisions } from './store.js';

export function redact(d) {
  return {
    ...d,
    title: 'Restricted decision',
    statement: 'Recorded from a page you cannot open. Ask the owner for details.',
    rationale: null,
    subject: null,
    source: { kind: d.source?.kind || 'confluence', title: 'restricted page', id: null, url: null },
    redacted: true,
  };
}

// Removes the rule's wording too, for outputs that would show triggers and cues.
export const withoutRuleText = (d) => (d.redacted ? { ...d, triggers: [], exceptions: [] } : d);

/** mode 'user': check page access as the current user; 'none': no user identity (MCP), redact every restricted one. */
export async function visibleDecisions(mode = 'user', decisions = null) {
  const all = decisions || (await listDecisions());
  const seen = new Map();
  const canView = async (pageId) => {
    if (mode !== 'user' || !pageId) return false;
    if (!seen.has(pageId)) {
      seen.set(
        pageId,
        api
          .asUser()
          .requestConfluence(route`/wiki/api/v2/pages/${pageId}`)
          .then((r) => r.ok)
          .catch(() => false),
      );
    }
    return seen.get(pageId);
  };
  return Promise.all(all.map(async (d) => (d.restricted && !(await canView(d.source?.id)) ? redact(d) : d)));
}

// Rovo (payload context has the agent id) runs as the user; external MCP clients have no user identity for page checks.
export const modeFor = (context, payload) => (payload?.context?.agentId || context?.accountId ? 'user' : 'none');
