import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Inline,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text,
  TextArea,
  Em,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const quoteStyle = xcss({ backgroundColor: 'color.background.neutral', padding: 'space.100', borderRadius: 'border.radius' });

const Evidence = ({ quote }) => (
  <Box xcss={quoteStyle}>
    <Text>
      {quote.before}
      <Strong>{quote.match}</Strong>
      {quote.after}
    </Text>
  </Box>
);

const meta = (d) =>
  [d.owner ? `Owner: ${d.owner}` : null, d.decidedAt ? `decided ${d.decidedAt}` : null, d.source?.title ? `source: ${d.source.title}` : null]
    .filter(Boolean)
    .join(' · ');

const Conflict = ({ c, ack, onChanged }) => {
  const [mode, setMode] = useState(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const d = c.decision;

  const acknowledge = async () => {
    setBusy(true);
    const r = await invoke('acknowledge', { decisionId: d.id, reason });
    setBusy(false);
    if (r.ok) {
      setMode(null);
      onChanged();
    } else setMsg(r.error);
  };
  const askOwner = async () => {
    setBusy(true);
    const r = await invoke('askOwner', { decisionId: d.id });
    setBusy(false);
    setMsg(r.ok ? 'Comment posted for the decision owner.' : r.error);
  };

  return (
    <SectionMessage appearance={ack ? 'information' : 'error'} title={`${d.id} · ${d.title}`}>
      <Stack space="space.100">
        <Text>{d.statement}</Text>
        {c.evidence.slice(0, 2).map((e, i) => (
          <Evidence key={i} quote={e.quote} />
        ))}
        <Text>
          <Em>{meta(d)}</Em>
        </Text>
        {ack ? (
          <Text>
            Acknowledged: “{ack.reason}”
          </Text>
        ) : null}
        {mode === 'ack' ? (
          <Stack space="space.100">
            <TextArea placeholder="Why is it OK to proceed anyway? (logged on the decision)" value={reason} onChange={(e) => setReason(e.target.value)} />
            <Inline space="space.100">
              <Button appearance="primary" onClick={acknowledge} isDisabled={busy}>
                Proceed with reason
              </Button>
              <Button appearance="subtle" onClick={() => setMode(null)}>
                Cancel
              </Button>
            </Inline>
          </Stack>
        ) : (
          !ack && (
            <Inline space="space.100">
              <Button onClick={askOwner} isDisabled={busy}>
                Ask owner
              </Button>
              <Button appearance="subtle" onClick={() => setMode('ack')}>
                Proceed anyway…
              </Button>
            </Inline>
          )
        )}
        {msg ? <Text>{msg}</Text> : null}
      </Stack>
    </SectionMessage>
  );
};

const App = () => {
  const [data, setData] = useState(null);
  const load = () => invoke('checkIssue').then(setData).catch((e) => setData({ error: String(e) }));
  useEffect(() => {
    load();
  }, []);

  if (!data) return <Spinner label="Checking decisions" />;
  if (data.error) return <SectionMessage appearance="warning" title="Could not check this work item"><Text>{data.error}</Text></SectionMessage>;

  const { result, acknowledged } = data;
  const open = result.conflicts.filter((c) => !acknowledged[c.decision.id]);
  const lozenge =
    result.verdict === 'conflict' ? (open.length ? <Lozenge appearance="removed">{`${open.length} conflict${open.length > 1 ? 's' : ''}`}</Lozenge> : <Lozenge appearance="moved">acknowledged</Lozenge>) : result.verdict === 'related' ? <Lozenge appearance="inprogress">related decisions</Lozenge> : <Lozenge appearance="success">clear</Lozenge>;

  return (
    <Stack space="space.200">
      <Inline space="space.100" alignBlock="center">
        {lozenge}
        <Text>
          {result.verdict === 'conflict'
            ? 'This work goes against a recorded decision.'
            : result.verdict === 'related'
              ? result.compliant.length
                ? 'No conflicts. This work complies with the decisions below.'
                : 'No conflicts. These decisions are relevant:'
              : `No recorded decision applies (${result.decisionsChecked} checked).`}
        </Text>
      </Inline>
      {result.conflicts.map((c) => (
        <Conflict key={c.decision.id} c={c} ack={acknowledged[c.decision.id]} onChanged={load} />
      ))}
      {result.compliant.slice(0, 3).map((r) => (
        <SectionMessage key={r.decision.id} appearance="success" title={`Complies with ${r.decision.id} · ${r.decision.title}`}>
          <Text>{r.decision.statement}</Text>
          {r.evidence?.[0] ? (
            <Text>
              <Em>{`Mentions “${r.evidence[0].quote.match}” but ${r.evidence[0].reason}.`}</Em>
            </Text>
          ) : null}
        </SectionMessage>
      ))}
      {result.related.slice(0, 3).map((r) => (
        <SectionMessage key={r.decision.id} appearance="discovery" title={`Related: ${r.decision.id} · ${r.decision.title}`}>
          <Text>{r.decision.statement}</Text>
          <Text>
            <Em>{r.note}</Em>
          </Text>
        </SectionMessage>
      ))}
      <Button appearance="subtle" onClick={load}>
        Re-check
      </Button>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
