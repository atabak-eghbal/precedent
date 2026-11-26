// Teamwork Graph read side: what is on a person's plate across every Jira space, checked against decisions.
import api, { route } from '@forge/api';
import { checkText } from './domain/matcher.js';
import { visibleDecisions } from './visibility.js';
import { adfToText, isConsentError, userCanView } from './atlassian.js';

const ASSIGNED = `query guardrails_assignedWork($userId: ID!, $after: String) {
  atlassianUserAssignedJiraWorkItems(userId: $userId, first: 25, after: $after) {
    edges { node { __typename ... on JiraWorkItem { id } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

// Returns data even when some entries fail: a deleted work item can leave a null node in a connection, and the
// graph then reports an error next to otherwise good data. Only a response with no data at all is an error.
async function graphQuery(query, variables, operationName) {
  const res = await api.asUser().requestTeamworkGraph(query, variables, operationName);
  const body = await res.json();
  if (body.errors?.length) {
    console.log('graph partial errors', operationName, JSON.stringify(body.errors.map((e) => e.message)).slice(0, 300));
    if (!body.data) throw new Error(body.errors.map((e) => e.message).join('; '));
  }
  return body.data;
}

// ari:cloud:jira:<cloudId>:issue/<issueId>
export function parseIssueAri(ari) {
  const m = /^ari:cloud:jira:([^:]+):issue\/(\d+)$/.exec(ari || '');
  return m ? { cloudId: m[1], issueId: m[2] } : null;
}

export async function assignedWorkItemIds(accountId, cloudId, max = 100) {
  const userId = `ari:cloud:identity::user/${accountId}`;
  const ids = [];
  let after = null;
  do {
    const data = await graphQuery(ASSIGNED, { userId, after }, 'guardrails_assignedWork');
    const conn = data?.atlassianUserAssignedJiraWorkItems;
    for (const e of conn?.edges || []) {
      if (!e?.node) continue; // a work item that no longer exists
      const p = parseIssueAri(e.node?.id);
      if (p && (!cloudId || p.cloudId === cloudId)) ids.push(p.issueId);
    }
    after = conn?.pageInfo?.hasNextPage ? conn.pageInfo.endCursor : null;
  } while (after && ids.length < max);
  return ids.slice(0, max);
}

async function search(requester, jql) {
  const res = await requester.requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jql, fields: ['summary', 'description', 'project', 'status'], maxResults: 100 }),
  });
  if (!res.ok) throw Object.assign(new Error(`Could not read work items (HTTP ${res.status})`), { status: res.status });
  return (await res.json()).issues || [];
}

export async function checkMyWork(accountId, cloudId) {
  if (!accountId) return { error: 'No user context.' };
  let source = 'teamwork-graph';
  let issues;
  let graphItems = 0;
  try {
    const ids = await assignedWorkItemIds(accountId, cloudId);
    graphItems = ids.length;
    issues = ids.length ? await search(api.asUser(), `id in (${ids.join(',')}) ORDER BY updated DESC`) : [];
  } catch (e) {
    console.log('graph read failed', JSON.stringify({ name: e?.name, code: e?.code, status: e?.status, message: String(e?.message || '').slice(0, 200) }));
    if (!isConsentError(e)) throw e;
    // Outside clients without per-user consent: Jira search as the app, filtered to items the user can view.
    source = 'jira-search (Teamwork Graph needs per-user consent from this client)';
    const all = await search(api.asApp(), `assignee = "${accountId}" AND statusCategory != Done ORDER BY updated DESC`);
    issues = [];
    for (const i of all.slice(0, 50)) if (await userCanView(i.key, accountId)) issues.push(i);
  }
  if (!issues.length) return { source, items: [], note: 'No Jira work items are assigned to you.' };
  const body = { issues };
  const decisions = await visibleDecisions(String(source).startsWith('jira-search') ? 'none' : 'user');
  const items = (body.issues || []).map((i) => {
    const text = [i.fields?.summary, adfToText(i.fields?.description)].filter(Boolean).join('\n');
    const r = checkText(text, decisions, { project: i.fields?.project?.key });
    return {
      key: i.key,
      summary: i.fields?.summary,
      status: i.fields?.status?.name,
      verdict: r.verdict,
      conflicts: r.conflicts.map((c) => ({ id: c.decision.id, title: c.decision.title, evidence: c.evidence[0]?.quote.match })),
    };
  });
  items.sort((a, b) => (a.verdict === 'conflict' ? -1 : 0) - (b.verdict === 'conflict' ? -1 : 0));
  return { source, graphItems, items, conflicts: items.filter((i) => i.verdict === 'conflict').length };
}

// Team context from Teamwork Graph: you -> your teams -> their members -> what each member is assigned. Every item is
// checked against decisions; for a conflict the graph is asked whether a pull request is already linked, which turns
// the recommendation from "fix the plan" into "review the pull request before it merges".
const USER_TEAMS = `query precedent_userTeams($userId: ID!) {
  atlassianUserInTeams(userId: $userId, first: 5) { edges { node { __typename ... on AtlassianTeam { id displayName } } } }
}`;
const USER_TEAMS_BARE = `query precedent_userTeamsBare($userId: ID!) {
  atlassianUserInTeams(userId: $userId, first: 5) { edges { node { __typename ... on AtlassianTeam { id } } } }
}`;
const TEAM_MEMBERS = `query precedent_teamMembers($teamAri: ID!) {
  atlassianTeamMembers(teamAri: $teamAri, first: 25) { edges { node { __typename ... on AtlassianUser { id } } } }
}`;
const LINKED_PRS = `query precedent_linkedPullRequests($id: ID!) {
  jiraWorkItemLinkedExternalPullRequests(id: $id, first: 5) { edges { node { __typename } } }
}`;

async function userTeams(accountId, trace) {
  const userId = `ari:cloud:identity::user/${accountId}`;
  let data;
  try {
    data = await graphQuery(USER_TEAMS, { userId }, 'precedent_userTeams');
    // The graph can briefly answer with no teams while it re-indexes (e.g. right after assignments change): retry once.
    if (!(data?.atlassianUserInTeams?.edges || []).length) {
      await new Promise((r) => setTimeout(r, 800));
      data = await graphQuery(USER_TEAMS, { userId }, 'precedent_userTeams');
      trace.push('teams: retried once after an empty answer');
    }
  } catch (e) {
    trace.push(`teams with names failed: ${String(e.message).slice(0, 160)}`);
    data = await graphQuery(USER_TEAMS_BARE, { userId }, 'precedent_userTeamsBare');
  }
  const edges = data?.atlassianUserInTeams?.edges || [];
  trace.push(`team edges: ${edges.length}, with node: ${edges.filter((e) => e?.node).length}, typed: ${edges.filter((e) => e?.node?.id).length}, types: ${[...new Set(edges.map((e) => e?.node?.__typename))].join('/')}`);
  return edges.map((e) => e?.node).filter((n) => n?.id).map((n) => ({ id: n.id, name: n.displayName || null }));
}

async function teamMembers(teamAri) {
  const data = await graphQuery(TEAM_MEMBERS, { teamAri }, 'precedent_teamMembers');
  return (data?.atlassianTeamMembers?.edges || [])
    .map((e) => e?.node?.id)
    .filter(Boolean)
    .map((ari) => (ari.match(/user\/(.+)$/) || [])[1])
    .filter(Boolean);
}

async function linkedPullRequests(cloudId, issueId) {
  try {
    const data = await graphQuery(LINKED_PRS, { id: `ari:cloud:jira:${cloudId}:issue/${issueId}` }, 'precedent_linkedPullRequests');
    return (data?.jiraWorkItemLinkedExternalPullRequests?.edges || []).filter((e) => e?.node).length;
  } catch {
    return null; // unknown, not zero
  }
}

// Teammates of the user, from Teamwork Graph (first team with other members). Used by demo setup to spread demo work.
export async function teammateIds(accountId, max = 3) {
  const trace = [];
  for (const t of (await userTeams(accountId, trace)).slice(0, 3)) {
    const ids = (await teamMembers(t.id).catch(() => [])).filter((id) => id !== accountId);
    if (ids.length) return ids.slice(0, max);
  }
  return [];
}

export async function checkMyTeam(accountId, cloudId) {
  if (!accountId) return { error: 'No user context.' };
  const trace = [];
  try {
    const teams = (await userTeams(accountId, trace)).slice(0, 3);
    trace.push(`teams: ${teams.length}`);
    if (!teams.length) return { source: 'teamwork-graph', teams: [], items: [], note: 'Teamwork Graph lists no teams for you.', trace };
    const members = new Map(); // accountId -> team names
    let memberFailures = 0;
    for (const t of teams) {
      const ids = await teamMembers(t.id).catch((e) => (memberFailures++, trace.push(`members of ${t.name || t.id} failed: ${String(e.message).slice(0, 120)}`), []));
      t.members = ids.length;
      for (const id of ids) members.set(id, [...(members.get(id) || []), t.name || 'team']);
    }
    if (!members.has(accountId)) members.set(accountId, ['you']); // always include the person asking
    trace.push(`members: ${members.size}`);
    const issueIds = new Set();
    let workFailures = 0;
    const checkedMembers = [...members.keys()].slice(0, 40);
    const perMember = [];
    for (const id of checkedMembers) {
      const got = await assignedWorkItemIds(id, cloudId, 25).catch((e) => (workFailures++, perMember.push(`fail:${String(e.message).slice(0, 80)}`), null));
      if (got) {
        perMember.push(got.length);
        for (const iid of got) issueIds.add(iid);
      }
      if (issueIds.size >= 150) break;
    }
    trace.push(`per member: ${perMember.join(',')}`);
    trace.push(`work items: ${issueIds.size}`);
    const ids = [...issueIds];
    const issues = [];
    for (let i = 0; i < ids.length; i += 50) {
      const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ jql: `id in (${ids.slice(i, i + 50).join(',')}) AND statusCategory != Done ORDER BY updated DESC`, fields: ['summary', 'description', 'project', 'status', 'assignee'], maxResults: 50 }),
      });
      if (res.ok) issues.push(...((await res.json()).issues || []));
    }
    const decisions = await visibleDecisions('user');
    const items = issues.map((i) => {
      const text = [i.fields?.summary, adfToText(i.fields?.description)].filter(Boolean).join('\n');
      const r = checkText(text, decisions, { project: i.fields?.project?.key });
      return {
        key: i.key,
        id: i.id,
        summary: i.fields?.summary,
        status: i.fields?.status?.name,
        assignee: i.fields?.assignee?.displayName || null,
        verdict: r.verdict,
        conflicts: r.conflicts.map((c) => ({ id: c.decision.id, title: c.decision.title, evidence: c.evidence[0]?.quote.match })),
      };
    });
    for (const it of items.filter((x) => x.verdict === 'conflict').slice(0, 15)) {
      it.pullRequests = await linkedPullRequests(cloudId, it.id);
      it.action = it.pullRequests === null
        ? 'Change the plan, or ask the owner (linked pull requests could not be read)'
        : it.pullRequests
          ? `A pull request is linked: review it against ${it.conflicts[0].id}`
          : 'Change the plan before work starts, or ask the owner';
    }
    items.sort((a, b) => (b.verdict === 'conflict') - (a.verdict === 'conflict') || (b.pullRequests || 0) - (a.pullRequests || 0));
    const conflicts = items.filter((i) => i.verdict === 'conflict').length;
    // Say what was not covered instead of implying completeness.
    const limits = [
      teams.length === 3 ? 'first 3 teams' : null,
      members.size > checkedMembers.length ? `first ${checkedMembers.length} of ${members.size} members` : null,
      'up to 25 assigned items per member',
      memberFailures ? `${memberFailures} team member list(s) could not be read` : null,
      workFailures ? `${workFailures} member work list(s) could not be read` : null,
    ].filter(Boolean);
    return { source: 'teamwork-graph', teams: teams.map((t) => ({ name: t.name, members: t.members })), members: members.size, items, conflicts, coverage: limits.join('; '), trace };
  } catch (e) {
    trace.push(`failed: ${String(e.message || e).slice(0, 200)}`);
    if (isConsentError(e)) return { error: 'Teamwork Graph needs your consent in this client; open the Decision Register in Jira once.', trace };
    return { error: `Could not read your team's work from Teamwork Graph: ${String(e.message || e).slice(0, 200)}`, trace };
  }
}
