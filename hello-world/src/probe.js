import api, { route } from '@forge/api';

// Ground truth from Jira's REST API, to tell "graph has no data" apart from "graph silently filtered it".
async function jiraCount(jql) {
  try {
    const res = await api
      .asUser()
      .requestJira(route`/rest/api/3/search/jql?jql=${jql}&maxResults=5&fields=summary`);
    const body = await res.json();
    const issues = body.issues ?? [];
    return { status: res.status, returned: issues.length, sample: issues.map((i) => `${i.key} ${i.fields?.summary ?? ''}`) };
  } catch (e) {
    return { status: 'exception', error: String(e && e.message ? e.message : e) };
  }
}

// Toolchain probe: can this app read Teamwork Graph as the current user?
// Used by the Rovo action, the MCP tool and the issue panel.

const ECHO = `query geist_echoProbe { echo(myString: "teamwork graph reachable") }`;

// The docs' example selects `title`, which JiraWorkItem does not have. Ask the schema which scalar fields exist,
// then select only those, so the probe adapts instead of guessing.
const INTROSPECT = `query geist_typeFields {
  jira: __type(name: "JiraWorkItem") { fields { name type { kind name ofType { kind name } } } }
  page: __type(name: "ConfluencePage") { fields { name type { kind name ofType { kind name } } } }
}`;

const PREFERRED = ['key', 'summary', 'title', 'name', 'displayName', 'url', 'webUrl', 'createdAt', 'lastUpdatedAt'];

function scalarFields(typeInfo) {
  const fields = typeInfo?.fields ?? [];
  return fields
    .filter((f) => {
      const t = f.type?.kind === 'NON_NULL' ? f.type.ofType : f.type;
      return t?.kind === 'SCALAR' || t?.kind === 'ENUM';
    })
    .map((f) => f.name);
}

function pick(available) {
  const chosen = PREFERRED.filter((n) => available.includes(n));
  return ['id', ...chosen.filter((n) => n !== 'id')];
}

function assignedQuery(jiraFields) {
  return `query geist_assignedWork($userId: ID!) {
  atlassianUserAssignedJiraWorkItems(userId: $userId, first: 10) {
    edges { node { __typename ... on JiraWorkItem { ${jiraFields.join(' ')} } } }
    pageInfo { hasNextPage }
  }
}`;
}

function recentQuery(jiraFields, pageFields) {
  return `query geist_recentlyViewed($userId: ID!) {
  atlassianUserRecentlyViewed(userId: $userId, since: "P30D", first: 10) {
    edges { node { __typename ... on JiraWorkItem { ${jiraFields.join(' ')} } ... on ConfluencePage { ${pageFields.join(' ')} } } }
  }
}`;
}

function label(n) {
  return n.key && n.summary ? `${n.key} ${n.summary}` : n.summary ?? n.title ?? n.name ?? n.displayName ?? n.key ?? n.id;
}

async function run(query, variables, operationName) {
  try {
    const res = await api.asUser().requestTeamworkGraph(query, variables, operationName);
    const body = await res.json();
    return { status: res.status, data: body.data ?? null, errors: body.errors ?? null };
  } catch (e) {
    return { status: 'exception', data: null, errors: [{ message: String(e && e.message ? e.message : e) }] };
  }
}

function nodes(result, field) {
  const edges = result.data?.[field]?.edges ?? [];
  return edges.map((e) => e.node).filter(Boolean);
}

export async function probeTeamworkGraph(accountId) {
  if (!accountId) {
    return { ok: false, reason: 'No user context: Teamwork Graph reads run as the current user.' };
  }
  const userId = `ari:cloud:identity::user/${accountId}`;
  const echo = await run(ECHO, {}, 'geist_echoProbe');
  const schema = await run(INTROSPECT, {}, 'geist_typeFields');
  const jiraAvailable = scalarFields(schema.data?.jira);
  const pageAvailable = scalarFields(schema.data?.page);
  const jiraFields = pick(jiraAvailable);
  const pageFields = pick(pageAvailable);
  const assigned = await run(assignedQuery(jiraFields), { userId }, 'geist_assignedWork');
  const recent = await run(recentQuery(jiraFields, pageFields), { userId }, 'geist_recentlyViewed');

  const jiraAssigned = await jiraCount('assignee = currentUser() ORDER BY updated DESC');
  const jiraViewed = await jiraCount('issuekey in issueHistory() ORDER BY lastViewed DESC');
  const jiraAny = await jiraCount('ORDER BY created DESC');

  const assignedNodes = nodes(assigned, 'atlassianUserAssignedJiraWorkItems');
  const recentNodes = nodes(recent, 'atlassianUserRecentlyViewed');
  const report = {
    ok: echo.data?.echo === 'teamwork graph reachable' && !assigned.errors && !recent.errors,
    echo: { status: echo.status, value: echo.data?.echo ?? null, errors: echo.errors },
    schema: {
      errors: schema.errors,
      jiraWorkItemScalarFields: jiraAvailable,
      confluencePageScalarFields: pageAvailable,
      selected: { jira: jiraFields, page: pageFields },
    },
    assignedWorkItems: {
      status: assigned.status,
      count: assignedNodes.length,
      sample: assignedNodes.slice(0, 5).map((n) => ({ type: n.__typename, label: label(n) })),
      errors: assigned.errors,
    },
    recentlyViewed: {
      status: recent.status,
      count: recentNodes.length,
      sample: recentNodes.slice(0, 5).map((n) => ({ type: n.__typename, label: label(n) })),
      errors: recent.errors,
    },
    jiraGroundTruth: { assignedToMe: jiraAssigned, viewedByMe: jiraViewed, anyOnSite: jiraAny },
  };
  console.log('twg-probe', JSON.stringify(report));
  return report;
}

// Rovo action / MCP tool handler: (payload, context)
export async function twgProbeAction(payload, context) {
  const redactKeys = (o) => (o && typeof o === 'object' ? Object.keys(o) : typeof o);
  console.log('twg-probe-context', JSON.stringify({
    payloadKeys: redactKeys(payload),
    payloadContextKeys: redactKeys(payload?.context),
    contextKeys: redactKeys(context),
    principalKeys: redactKeys(context?.principal),
    hasAccountId: Boolean(context?.accountId || payload?.context?.accountId || context?.principal?.accountId),
  }));
  const accountId = context?.accountId ?? payload?.context?.accountId ?? context?.principal?.accountId;
  return probeTeamworkGraph(accountId);
}
