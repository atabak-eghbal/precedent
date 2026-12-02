import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  UserPicker,
  Box,
  Button,
  DynamicTable,
  Em,
  Heading,
  Inline,
  Label,
  Link,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Strong,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  TextArea,
  Textfield,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { decisionMeta, shortDate, shortTime } from './format.js';

const itemLink = (key) => <Link href={`/browse/${key}`}>{key}</Link>;

const pad = xcss({ paddingBlock: 'space.200' });
const quoteStyle = xcss({ backgroundColor: 'color.background.neutral', padding: 'space.100', borderRadius: 'border.radius' });

const statusLozenge = (s) => <Lozenge appearance={s === 'active' ? 'success' : s === 'superseded' ? 'moved' : s === 'proposed' ? 'new' : 'removed'}>{s}</Lozenge>;
const ruleLozenge = (k) => <Lozenge appearance={k === 'forbid' ? 'removed' : k === 'require' ? 'inprogress' : 'default'}>{k}</Lozenge>;

const DecisionsTab = ({ decisions, stats = {}, reload }) => {
  const [busy, setBusy] = useState(null);
  const [msg, setMsg] = useState(null);
  const toggle = (d) => setTo(d, d.status === 'active' ? 'revoked' : 'active');
  const setTo = async (d, status) => {
    setBusy(d.id);
    const r = await invoke('setStatus', { id: d.id, status });
    setBusy(null);
    setMsg(r.ok ? null : (r.errors || [r.error]).join('; '));
    reload();
  };
  const widths = [7, 41, 8, 11, 10, 8, 8, 7];
  const head = { cells: ['ID', 'Decision', 'Rule', 'Owner', 'Decided', 'Status', 'Caught', ''].map((c, i) => ({ key: String(i), content: c, width: widths[i] })) };
  // "Caught": conflicts flagged by this rule; the false-alarm rate comes from "Not a conflict" reports.
  const caught = (d) => {
    const s = stats[d.id];
    if (!s || !(s.flagged || s.falsePositives)) return '—';
    const fp = s.falsePositives || 0;
    const rate = Math.round((100 * fp) / Math.max(1, s.flagged));
    return `${s.flagged}${s.corrected ? ` · ${s.corrected} fixed` : ''}${fp ? ` · ${rate}% false` : ''}`;
  };
  const rows = decisions.map((d) => ({
    key: d.id,
    cells: [
      { key: 'id', content: <Strong>{d.id}</Strong> },
      {
        key: 'title',
        content: (
          <Stack space="space.050">
            <Text>
              <Strong>{d.title}</Strong>
            </Text>
            <Text>{d.statement}</Text>
            <Text>
              <Em>{[d.source?.title, d.supersededBy ? `superseded by ${d.supersededBy}` : null, d.supersedes ? `supersedes ${d.supersedes}` : null].filter(Boolean).join(' · ')}</Em>
            </Text>
          </Stack>
        ),
      },
      { key: 'rule', content: ruleLozenge(d.ruleKind) },
      { key: 'owner', content: d.owner?.displayName || '—' },
      { key: 'decided', content: d.decidedAt ? shortDate(d.decidedAt) : '—' },
      {
        key: 'status',
        content: (
          <Stack space="space.050">
            {statusLozenge(d.status)}
            {d.restricted ? <Lozenge appearance="default">restricted source</Lozenge> : null}
            {d.demo ? <Lozenge appearance="new">demo</Lozenge> : null}
          </Stack>
        ),
      },
      { key: 'caught', content: caught(d) },
      {
        key: 'act',
        content:
          d.status === 'superseded' ? null : d.status === 'proposed' ? (
            <Stack space="space.050">
              <Button appearance="primary" isDisabled={busy === d.id} onClick={() => setTo(d, 'active')}>
                Approve
              </Button>
              <Button appearance="subtle" isDisabled={busy === d.id} onClick={() => setTo(d, 'revoked')}>
                Reject
              </Button>
            </Stack>
          ) : (
            <Button appearance="subtle" isDisabled={busy === d.id} onClick={() => toggle(d)}>
              {d.status === 'active' ? 'Revoke' : 'Reactivate'}
            </Button>
          ),
      },
    ],
  }));
  const active = decisions.filter((d) => d.status === 'active').length;
  const proposed = decisions.filter((d) => d.status === 'proposed').length;
  const totals = Object.values(stats).reduce(
    (a, s) => ({ flagged: a.flagged + (s.flagged || 0), fp: a.fp + (s.falsePositives || 0), open: a.open + (s.open || 0), corrected: a.corrected + (s.corrected || 0) }),
    { flagged: 0, fp: 0, open: 0, corrected: 0 },
  );
  return (
    <Box xcss={pad}>
      <Stack space="space.200">
        <Text>{`${active} active decisions guard new work in Jira, Rovo and connected coding agents.`}</Text>
        {totals.flagged ? (
          <Text>
            <Strong>{`${totals.flagged} conflict findings`}</Strong>
            {` (each work item, plan or diff counted once per decision) · ${totals.corrected} corrected · ${totals.open} open now · ${totals.fp ? `${Math.round((100 * totals.fp) / totals.flagged)}% dismissed as false alarms` : 'no false alarms reported'}`}
          </Text>
        ) : null}
        {proposed ? (
          <SectionMessage appearance="discovery" title={`${proposed} proposed by coding agents, waiting for approval`}>
            <Text>Proposed decisions are shown as related but never block work until a site admin approves them.</Text>
          </SectionMessage>
        ) : null}
        {msg ? <SectionMessage appearance="warning"><Text>{msg}</Text></SectionMessage> : null}
        {!decisions.length ? (
          <SectionMessage appearance="information" title="No decisions recorded yet">
            <Text>Capture them from a Confluence page with the Precedent agent in Rovo, record one in the Record a decision tab, or load the demo set under Demo setup.</Text>
          </SectionMessage>
        ) : null}
        <DynamicTable head={head} rows={rows} rowsPerPage={20} />
      </Stack>
    </Box>
  );
};

const TryTab = () => {
  const [text, setText] = useState('Remember the cart between visits by saving it to localStorage');
  const [res, setRes] = useState(null);
  const run = async () => setRes(await invoke('checkText', { text }));
  const r = res?.result;
  return (
    <Box xcss={pad}>
      <Stack space="space.200">
        <Text>Paste a ticket, a design note or a coding agent's plan. The verdict comes from the stored guardrails, not a model.</Text>
        <TextArea value={text} onChange={(e) => setText(e.target.value)} />
        <Inline>
          <Button appearance="primary" onClick={run}>
            Check against decisions
          </Button>
        </Inline>
        {res?.error ? <SectionMessage appearance="warning"><Text>{res.error}</Text></SectionMessage> : null}
        {r ? (
          <Stack space="space.150">
            {r.truncated ? (
              <SectionMessage appearance="warning" title="Only the first 50,000 characters were checked">
                <Text>Check the rest separately before relying on this result.</Text>
              </SectionMessage>
            ) : null}
            <Inline space="space.100">
              {r.verdict === 'conflict' ? <Lozenge appearance="removed">conflict</Lozenge> : r.verdict === 'related' ? <Lozenge appearance="inprogress">related</Lozenge> : <Lozenge appearance="success">clear</Lozenge>}
              <Text>{`${r.decisionsChecked} decisions checked`}</Text>
            </Inline>
            {r.conflicts.map((c) => (
              <SectionMessage key={c.decision.id} appearance="error" title={`${c.decision.id} · ${c.decision.title}`}>
                <Text>{c.decision.statement}</Text>
                {c.evidence.slice(0, 2).map((e, i) => (
                  <Box key={i} xcss={quoteStyle}>
                    <Text>
                      {e.quote.before}
                      <Strong>{e.quote.match}</Strong>
                      {e.quote.after}
                    </Text>
                  </Box>
                ))}
                <Text>
                  <Em>{decisionMeta(c.decision, !c.decision.source?.url)}</Em>
                  {c.decision.source?.url ? (
                    <>
                      {' · source: '}
                      <Link href={c.decision.source.url} openNewTab>
                        {c.decision.source.title || 'decision record'}
                      </Link>
                    </>
                  ) : null}
                </Text>
              </SectionMessage>
            ))}
            {[...r.compliant, ...r.related].map((x) => (
              <SectionMessage key={x.decision.id} appearance="discovery" title={`${x.decision.id} · ${x.decision.title}`}>
                <Text>
                  <Em>{x.note}</Em>
                </Text>
              </SectionMessage>
            ))}
          </Stack>
        ) : null}
      </Stack>
    </Box>
  );
};

const RULES = [
  { label: 'Forbid', value: 'forbid' },
  { label: 'Require', value: 'require' },
  { label: 'Prefer', value: 'prefer' },
];

const RecordTab = ({ decisions, reload }) => {
  const empty = { title: '', statement: '', rationale: '', ruleKind: 'forbid', subject: '', triggers: '', topics: '', exceptions: '', ownerName: '', ownerAccountId: '', sourceTitle: '', supersedes: '' };
  const [f, setF] = useState(empty);
  const [formKey, setFormKey] = useState(0);
  const [res, setRes] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const active = decisions.filter((d) => d.status === 'active').map((d) => ({ label: `${d.id} · ${d.title}`, value: d.id }));
  const [preview, setPreview] = useState(null);
  const runPreview = async () => setPreview(await invoke('previewRule', { triggers: f.triggers, exceptions: f.exceptions, ruleKind: f.ruleKind }));
  const save = async () => {
    const r = await invoke('createDecision', f);
    setRes(r);
    if (r.ok) {
      setF(empty);
      setFormKey((k) => k + 1);
      reload();
    }
  };
  const field = (k, label, ph, area) => (
    <Stack space="space.050">
      <Label labelFor={k}>{label}</Label>
      {area ? <TextArea id={k} value={f[k]} placeholder={ph} onChange={set(k)} /> : <Textfield id={k} value={f[k]} placeholder={ph} onChange={set(k)} />}
    </Stack>
  );
  return (
    <Box xcss={pad}>
      <Stack space="space.150">
        {field('title', 'Title', 'No session or cart data in browser storage')}
        {field('statement', 'Decision', 'What was decided, in one or two sentences', true)}
        <Stack space="space.050">
          <Label labelFor="ruleKind">Rule</Label>
          <Select inputId="ruleKind" options={RULES} value={RULES.find((o) => o.value === f.ruleKind)} onChange={(o) => setF({ ...f, ruleKind: o.value })} />
        </Stack>
        {field('triggers', 'Violation triggers', 'localStorage|IndexedDB + token|cart, client-side session', true)}
        <Text>
          <Em>Comma separated. a|b matches any of them; a|b + c|d needs one of each, close together.</Em>
        </Text>
        {field('topics', 'Applies to (optional)', 'Where the decision applies, e.g. migration|schema change + table. Matching work gets a reminder, not a conflict.')}
        {field('exceptions', 'Compliance cues', 'Phrases that mean the work complies when near a trigger (e.g. server side, httpOnly cookie)')}
        {field('rationale', 'Why', 'The reason, so people can judge exceptions', true)}
        <UserPicker
          key={`owner-${formKey}`}
          name="owner"
          label="Owner"
          description="Who can supersede it. Ask owner notifies this person."
          placeholder="Find a person on this site"
          onChange={(u) => setF((cur) => ({ ...cur, ownerAccountId: u?.id || '', ownerName: u?.name || '' }))}
        />
        {field('sourceTitle', 'Source', 'Page, meeting or ticket where it was decided')}
        <Stack space="space.050">
          <Label labelFor="supersedes">Supersedes (optional)</Label>
          <Select key={`sup-${formKey}`} inputId="supersedes" isClearable options={active} onChange={(o) => setF({ ...f, supersedes: o ? o.value : '' })} />
        </Stack>
        <Inline space="space.100">
          <Button onClick={runPreview}>Preview on last 90 days</Button>
          <Button appearance="primary" onClick={save}>
            Record decision
          </Button>
        </Inline>
        {preview?.error ? <SectionMessage appearance="warning"><Text>{preview.error}</Text></SectionMessage> : null}
        {preview && !preview.error ? (
          <SectionMessage appearance={preview.matches.length ? 'warning' : 'information'} title={`Would have flagged ${preview.matches.length} of ${preview.scanned} work items updated in the last ${preview.days} days`}>
            {preview.matches.slice(0, 8).map((m) => (
              <Text key={m.key}>
                {`${m.key} ${m.summary} — `}
                <Strong>{m.evidence?.match || ''}</Strong>
              </Text>
            ))}
            {preview.compliant ? <Text>{`${preview.compliant} more mention the topic but comply.`}</Text> : null}
          </SectionMessage>
        ) : null}
        {res ? (
          res.ok ? (
            <SectionMessage appearance="success" title={`${res.decision.status === 'proposed' ? 'Proposed' : 'Recorded'} ${res.decision.id}`}>
              <Text>{res.decision.status === 'proposed' ? 'A site admin approves it in the Register before new work is checked against it.' : 'New work matching its triggers is now flagged.'}</Text>
            </SectionMessage>
          ) : (
            <SectionMessage appearance="warning" title="Not recorded">
              <Text>{res.errors.join('; ')}</Text>
            </SectionMessage>
          )
        ) : null}
      </Stack>
    </Box>
  );
};

const ActivityTab = () => {
  const [events, setEvents] = useState(null);
  useEffect(() => {
    invoke('activity').then((r) => setEvents(r.events));
  }, []);
  if (!events) return <Spinner />;
  const checks = events.filter((e) => e.type === 'check');
  const caught = checks.filter((e) => e.verdict === 'conflict').length;
  const describe = (e) =>
    e.type === 'check' ? (
      <>
        {`Check (${e.source}) `}
        {e.workItem ? itemLink(e.workItem) : null}
        {`: ${e.verdict}${e.conflicts?.length ? ' — ' + e.conflicts.join(', ') : ''}`}
      </>
    ) : e.type === 'false-positive' ? (
      <>
        {itemLink(e.workItem)}
        {`: ${e.decisionId} reported as not a conflict`}
      </>
    ) : e.type === 'acknowledged' ? (
      <>
        {itemLink(e.workItem)}
        {` proceeded despite ${e.decisionId}${e.reasonHidden ? ' (reason visible to site admins)' : e.reason ? `: “${e.reason}”` : ''}`}
      </>
    ) : e.type === 'asked-owner' ? (
      <>
        {itemLink(e.workItem)}
        {`: asked the owner of ${e.decisionId}`}
      </>
    ) : e.type === 'demo-setup' ? (
      e.ok ? 'Demo workspace set up' : 'Demo setup finished with problems'
    ) : (
      `${e.decisionId || ''} ${e.type}${e.by ? ' by ' + e.by : ''}`.trim()
    );
  // The trigger can fire twice for one change (create, then label update); show identical neighbours once.
  const sig = (e) => [e.type, e.workItem, e.verdict, (e.conflicts || []).join(), e.decisionId, e.at?.slice(0, 16)].join('|');
  const shown = events.filter((e, i) => i === 0 || sig(e) !== sig(events[i - 1])).slice(0, 40);
  return (
    <Box xcss={pad}>
      <Stack space="space.100">
        <Text>{`${checks.length} checks, ${caught} conflicts caught.`}</Text>
        {shown.map((e, i) => (
          <Text key={i}>
            <Em>{shortTime(e.at)}</Em>
            {'  '}
            {describe(e)}
          </Text>
        ))}
      </Stack>
    </Box>
  );
};

const MyWorkTab = () => {
  const [r, setR] = useState(null);
  useEffect(() => {
    invoke('myWork').then(setR).catch((e) => setR({ error: String(e) }));
  }, []);
  if (!r) return <Spinner label="Asking Teamwork Graph for your work" />;
  if (r.error) return <SectionMessage appearance="warning" title="Could not read your work"><Text>{r.error}</Text></SectionMessage>;
  const head = { cells: ['Work item', 'Status', 'Verdict', 'Decision'].map((c, i) => ({ key: String(i), content: c })) };
  const rows = (r.items || []).map((i) => ({
    key: i.key,
    cells: [
      {
        key: 'k',
        content: (
          <Text>
            {itemLink(i.key)}
            {` ${i.summary}`}
          </Text>
        ),
      },
      { key: 's', content: i.status || '' },
      { key: 'v', content: i.verdict === 'conflict' ? <Lozenge appearance="removed">conflict</Lozenge> : i.verdict === 'related' ? <Lozenge appearance="inprogress">related</Lozenge> : <Lozenge appearance="success">clear</Lozenge> },
      { key: 'd', content: i.conflicts.map((c) => `${c.id} (“${c.evidence}”)`).join(', ') },
    ],
  }));
  return (
    <Box xcss={pad}>
      <Stack space="space.200">
        <Text>{r.items?.length ? `Teamwork Graph found ${r.items.length} work items assigned to you across all spaces; ${r.conflicts} conflict with a recorded decision.` : r.note}</Text>
        {rows.length ? <DynamicTable head={head} rows={rows} rowsPerPage={20} /> : null}
      </Stack>
    </Box>
  );
};

const MyTeamTab = () => {
  const [r, setR] = useState(null);
  useEffect(() => {
    invoke('myTeam').then(setR).catch((e) => setR({ error: String(e) }));
  }, []);
  if (!r) return <Spinner label="Following your teams in Teamwork Graph" />;
  if (r.error) return <SectionMessage appearance="warning" title="Could not read your team's work"><Text>{r.error}</Text></SectionMessage>;
  if (!r.teams?.length) return <SectionMessage appearance="information" title="No teams found"><Text>{r.note || 'Teamwork Graph lists no teams for you.'}</Text></SectionMessage>;
  const head = { cells: ['Work item', 'Assignee', 'Verdict', 'Decision', 'Next step'].map((c, i) => ({ key: String(i), content: c })) };
  const rows = (r.items || []).map((i) => ({
    key: i.key,
    cells: [
      {
        key: 'k',
        content: (
          <Text>
            {itemLink(i.key)}
            {` ${i.summary}`}
          </Text>
        ),
      },
      { key: 'a', content: i.assignee || '—' },
      { key: 'v', content: i.verdict === 'conflict' ? <Lozenge appearance="removed">conflict</Lozenge> : i.verdict === 'related' ? <Lozenge appearance="inprogress">related</Lozenge> : <Lozenge appearance="default">no conflict</Lozenge> },
      { key: 'd', content: i.conflicts.map((c) => `${c.id} (“${c.evidence}”)`).join(', ') },
      { key: 'n', content: i.action ? (i.pullRequests ? <Lozenge appearance="moved">{`${i.pullRequests} linked PR${i.pullRequests > 1 ? 's' : ''}: review`}</Lozenge> : <Text>{i.action}</Text>) : '' },
    ],
  }));
  return (
    <Box xcss={pad}>
      <Stack space="space.200">
        <Text>
          {`Teamwork Graph: your teams (${r.teams.map((t) => `${t.name || 'team'}, ${t.members} people`).join('; ')}) have ${r.items.length} open work items; `}
          <Strong>{`${r.conflicts} conflict with a recorded decision`}</Strong>
          {'. Conflicts with a linked pull request come first.'}
        </Text>
        {r.coverage ? (
          <Text>
            <Em>{`Coverage: ${r.coverage}.`}</Em>
          </Text>
        ) : null}
        {rows.length ? <DynamicTable head={head} rows={rows} rowsPerPage={20} /> : null}
      </Stack>
    </Box>
  );
};

const GraphStatus = () => {
  const [g, setG] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = () => invoke('graphStatus').then(setG);
  useEffect(() => {
    load();
  }, []);
  if (!g) return null;
  const sync = async () => {
    setBusy(true);
    await invoke('graphSync');
    setBusy(false);
    load();
  };
  return g.connected ? (
    <SectionMessage appearance="success" title="Published to Teamwork Graph">
      <Text>{`Decisions are searchable in Rovo. Last sync: ${g.connection.lastSync ? shortTime(g.connection.lastSync) : 'pending'} (${g.connection.lastAccepted ?? 0} decisions). Index status of DEC-3: ${g.sample?.status || 'unknown'}.`}</Text>
      <Button appearance="subtle" isDisabled={busy} onClick={sync}>Sync now</Button>
    </SectionMessage>
  ) : (
    <SectionMessage appearance="information" title="Make decisions searchable in Rovo (optional)">
      <Text>An admin connects the Teamwork Graph connector once: admin.atlassian.com, Apps, Sites, this site, Connected apps, Precedent, Connections, Connect.</Text>
    </SectionMessage>
  );
};

const GettingStarted = () => {
  const [s, setS] = useState(null);
  useEffect(() => {
    invoke('demoState').then((r) => setS(r.state || {}));
  }, []);
  if (!s || s.status === 'done' || s.status === 'running') return null;
  return (
    <SectionMessage appearance="discovery" title="Getting started">
      <Text>1. Open the Demo setup tab and create the demo workspace (one click, about a minute; site admins only).</Text>
      <Text>2. Open PAY-1 in Jira to see a conflict with its evidence, owner and source.</Text>
      <Text>3. In Rovo, pick the Precedent agent and ask what was decided about order status.</Text>
      <Text>Demo setup also loads nine demo decisions for a fictional payments team (only into an empty register). Remove them any time under Demo setup; your own decisions stay.</Text>
    </SectionMessage>
  );
};

const DemoTab = ({ reload }) => {
  const [state, setState] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState(null);
  const [projectKey, setProjectKey] = useState('PAY');
  const refresh = () => invoke('demoState').then((r) => setState(r.state));
  useEffect(() => {
    refresh();
  }, []);
  useEffect(() => {
    if (state?.status !== 'running') return undefined;
    const t = setTimeout(() => {
      refresh();
      reload();
    }, 3000);
    return () => clearTimeout(t);
  }, [state]);
  const run = async () => {
    setBusy(true);
    setRes(null);
    let r;
    for (let step = 0; step < 16; step++) {
      r = await invoke('setupDemo', { projectKey });
      refresh();
      if (!r.ok || !r.more) break;
    }
    setBusy(false);
    setRes(r && !r.ok ? r : null);
    refresh();
    reload();
  };
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const removeDemo = async () => {
    if (!confirmRemove) {
      setConfirmRemove(true);
      return;
    }
    setConfirmRemove(false);
    setBusy(true);
    const r = await invoke('removeDemoDecisions');
    setBusy(false);
    setRes(r.ok ? null : { problems: r.errors || [r.error] });
    reload();
  };
  const reset = async () => {
    if (!confirmReset) {
      setConfirmReset(true);
      return;
    }
    setConfirmReset(false);
    setBusy(true);
    const r = await invoke('resetDemo');
    setBusy(false);
    setRes(r.ok ? null : { problems: r.errors || [r.error] });
    reload();
  };
  const running = busy && state?.status === 'running';
  const items = Object.entries(state?.workItems || {});
  return (
    <Box xcss={pad}>
      <Stack space="space.200">
        <GraphStatus />
        <Text>
          Creates a Confluence space with the pages behind each decision plus a meeting page to capture decisions from, and a
          Jira space with work items that conflict, comply or are unrelated. Safe to run again.
        </Text>
        <Stack space="space.050">
          <Label labelFor="projectKey">Jira space key (created if missing)</Label>
          <Textfield id="projectKey" value={projectKey} onChange={(e) => setProjectKey(e.target.value.toUpperCase())} />
        </Stack>
        <Inline space="space.100">
          <Button appearance="primary" isDisabled={busy || running} onClick={run}>
            {running ? 'Setting up…' : 'Set up demo workspace'}
          </Button>
          <Button appearance="subtle" isDisabled={busy} onClick={removeDemo}>
            {confirmRemove ? 'Click again: remove the demo decisions' : 'Remove demo decisions'}
          </Button>
          <Button appearance="subtle" isDisabled={busy} onClick={reset}>
            {confirmReset ? 'Click again: delete all decisions and restore the demo set' : 'Reset decisions to the demo set'}
          </Button>
        </Inline>
        {res?.problems?.length ? (
          <SectionMessage appearance="warning" title="Not done">
            {res.problems.map((p, i) => (
              <Text key={i}>{p}</Text>
            ))}
          </SectionMessage>
        ) : null}
        {running ? (
          <SectionMessage appearance="information" title="Setting up the demo workspace (about a minute)">
            <Text>{(state.progress || []).slice(-1)[0] || 'Queued'}</Text>
          </SectionMessage>
        ) : null}
        {state?.status === 'done' ? <SectionMessage appearance="success" title="Demo workspace ready"><Text>{`Open ${(Object.values(state.workItems || {}).find((w) => w.expect === 'conflict') || Object.values(state.workItems || {})[0])?.key || 'a demo work item'} to see a conflict in the Precedent panel.`}</Text></SectionMessage> : null}
        {state?.status === 'failed' ? (
          <SectionMessage appearance="warning" title="Some steps did not complete">
            {(state.problems || []).map((p, i) => (
              <Text key={i}>{p}</Text>
            ))}
          </SectionMessage>
        ) : null}
        {items.length ? (
          <Stack space="space.050">
            <Heading size="small">Demo work items</Heading>
            {items.map(([ref, w]) => (
              <Text key={ref}>
                {itemLink(w.key)}
                {` · expected: ${w.expect}`}
              </Text>
            ))}
          </Stack>
        ) : null}
        {state?.pages ? (
          <Stack space="space.050">
            <Heading size="small">Demo pages</Heading>
            {Object.entries(state.pages).map(([title, p]) => (
              <Text key={title}>{`${title}${p.capture ? '  (try: ask the Rovo agent to capture its decisions)' : ''}`}</Text>
            ))}
          </Stack>
        ) : null}
      </Stack>
    </Box>
  );
};

const App = () => {
  const [decisions, setDecisions] = useState(null);
  const [stats, setStats] = useState({});
  const reload = () =>
    invoke('listDecisions').then((r) => {
      setDecisions(r.decisions);
      setStats(r.stats || {});
    });
  useEffect(() => {
    reload();
  }, []);
  return (
    <Stack space="space.200">
      <Text>Decisions your team already made, enforced as guardrails on new work.</Text>
      <GettingStarted />
      {!decisions ? (
        <Spinner label="Loading decisions" />
      ) : (
        <Tabs id="register-tabs">
          <TabList>
            <Tab>Decisions</Tab>
            <Tab>My work</Tab>
            <Tab>My team</Tab>
            <Tab>Try a check</Tab>
            <Tab>Record a decision</Tab>
            <Tab>Activity</Tab>
            <Tab>Demo setup</Tab>
          </TabList>
          <TabPanel>
            <DecisionsTab decisions={decisions} stats={stats} reload={reload} />
          </TabPanel>
          <TabPanel>
            <MyWorkTab />
          </TabPanel>
          <TabPanel>
            <MyTeamTab />
          </TabPanel>
          <TabPanel>
            <TryTab />
          </TabPanel>
          <TabPanel>
            <RecordTab decisions={decisions} reload={reload} />
          </TabPanel>
          <TabPanel>
            <ActivityTab />
          </TabPanel>
          <TabPanel>
            <DemoTab reload={reload} />
          </TabPanel>
        </Tabs>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
