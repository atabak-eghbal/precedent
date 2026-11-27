import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Box, Em, Heading, Inline, Link, Lozenge, SectionMessage, Spinner, Stack, Strong, Text, xcss } from '@forge/react';
import { invoke } from '@forge/bridge';
import { decisionMeta } from './format.js';

const card = xcss({ padding: 'space.150', borderRadius: 'border.radius', backgroundColor: 'color.background.neutral.subtle', borderColor: 'color.border', borderWidth: 'border.width', borderStyle: 'solid' });

const App = () => {
  const [r, setR] = useState(null);
  useEffect(() => {
    invoke('pageDecisions').then(setR).catch((e) => setR({ error: String(e) }));
  }, []);
  if (!r) return <Spinner label="Loading decisions" />;
  if (r.error) return <SectionMessage appearance="warning"><Text>{r.error}</Text></SectionMessage>;
  if (!r.decisions.length) {
    return (
      <Stack space="space.100">
        <Heading size="small">No decisions recorded from this page yet</Heading>
        <Text>
          Open Rovo, pick the <Strong>Precedent</Strong> agent and ask it to <Em>capture the decisions on this page</Em>. It
          proposes each decision as a rule, tests it, and records the ones you confirm. New Jira work and coding agents'
          plans are then checked against them.
        </Text>
      </Stack>
    );
  }
  return (
    <Stack space="space.150">
      <Text>
        <Strong>{`${r.decisions.length} decision${r.decisions.length > 1 ? 's' : ''} from this page`}</Strong>
        {` ${r.decisions.length > 1 ? 'guard' : 'guards'} new work in Jira, Rovo and coding agents${r.caught ? `; ${r.caught} conflict${r.caught > 1 ? 's' : ''} caught so far` : ''}.`}
      </Text>
      {r.decisions.map((d) => (
        <Box key={d.id} xcss={card}>
          <Stack space="space.075">
            <Inline space="space.100" alignBlock="center">
              <Strong>{`${d.id} · ${d.title}`}</Strong>
              <Lozenge appearance={d.status === 'active' ? 'success' : d.status === 'proposed' ? 'new' : 'moved'}>{d.status}</Lozenge>
            </Inline>
            <Text>{d.statement}</Text>
            <Text>
              <Em>{decisionMeta(d, false)}</Em>
              {' · recorded from this page'}
            </Text>
            {d.flagged?.length ? (
              <Text>
                {'Open conflicts: '}
                {d.flagged.slice(0, 8).map((k, i) => (
                  <React.Fragment key={k}>
                    {i ? ', ' : ''}
                    <Link href={`/browse/${k}`}>{k}</Link>
                  </React.Fragment>
                ))}
              </Text>
            ) : (
              <Text>No open work items conflict with it.</Text>
            )}
          </Stack>
        </Box>
      ))}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
