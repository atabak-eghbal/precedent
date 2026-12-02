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
  Link,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { decisionMeta as meta } from './format.js';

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

const Conflict = ({ c, ack, onChanged }) => {
  const [mode, setMode] = useState(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const d = c.decision;

  const acknowledge = async (kind = 'proceed') => {
    setBusy(true);
    const r = await invoke('acknowledge', { decisionId: d.id, reason, kind });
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
          <Em>{meta(d, !d.source?.url)}</Em>
          {d.source?.url ? (
            <>
              {' · source: '}
              <Link href={d.source.url} openNewTab>
                {d.source.title || 'decision record'}
              </Link>
            </>
          ) : null}
        </Text>
        {ack ? (
          <Text>
            {ack.kind === 'false-positive' ? `Marked as not a conflict${ack.reason && ack.reason !== 'Not a conflict' ? `: “${ack.reason}”` : ''}` : `Proceeding anyway: “${ack.reason}”`}
          </Text>
        ) : null}
        {mode === 'ack' ? (
          <Stack space="space.100">
            <TextArea placeholder="Why is it OK to proceed anyway? (logged on the decision)" value={reason} onChange={(e) => setReason(e.target.value)} />
            <Inline space="space.100">
              <Button appearance="primary" onClick={() => acknowledge('proceed')} isDisabled={busy}>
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
              <Button appearance="subtle" onClick={() => acknowledge('false-positive')} isDisabled={busy}>
                Not a conflict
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
  const dismissed = result.conflicts.length > 0 && !open.length && result.conflicts.every((c) => acknowledged[c.decision.id]?.kind === 'false-positive');
  const lozenge =
    result.verdict === 'conflict' ? (open.length ? <Lozenge appearance="removed">{`${open.length} conflict${open.length > 1 ? 's' : ''}`}</Lozenge> : dismissed ? <Lozenge appearance="default">dismissed</Lozenge> : <Lozenge appearance="moved">proceeding anyway</Lozenge>) : result.verdict === 'related' ? <Lozenge appearance="inprogress">related decisions</Lozenge> : <Lozenge appearance="default">no conflict detected</Lozenge>;

  return (
    <Stack space="space.200">
      {result.truncated ? (
        <SectionMessage appearance="warning" title="Only part of this work item was checked">
          <Text>The text is longer than 50,000 characters; anything after that was not checked.</Text>
        </SectionMessage>
      ) : null}
      <Inline space="space.100" alignBlock="center" shouldWrap>
        {lozenge}
        <Text>
          {result.verdict === 'conflict'
            ? open.length
              ? 'This work goes against a recorded decision.'
              : dismissed
                ? 'Reported as not a conflict; counted in the rule\'s false-alarm rate.'
                : 'The team is proceeding despite a recorded decision; the reason is logged.'
            : result.verdict === 'related'
              ? result.compliant.length
                ? 'No conflict detected. This work appears to comply with the decisions below.'
                : 'No conflicts. These decisions are relevant:'
              : result.decisionsChecked
                ? `No conflict detected with the ${result.decisionsChecked} recorded decision${result.decisionsChecked > 1 ? 's' : ''}.`
                : 'No decisions are recorded yet. Capture one from a Confluence page with the Precedent agent, or load the demo set in Apps > Decision Register > Demo setup.'}
        </Text>
      </Inline>
      {result.conflicts.map((c) => (
        <Conflict key={c.decision.id} c={c} ack={acknowledged[c.decision.id]} onChanged={load} />
      ))}
      {result.compliant.slice(0, 3).map((r) => (
        <SectionMessage key={r.decision.id} appearance="success" title={`Appears to comply with ${r.decision.id} · ${r.decision.title}`}>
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
