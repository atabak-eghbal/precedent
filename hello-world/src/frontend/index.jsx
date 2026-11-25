import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Text, Heading, Lozenge, Code } from '@forge/react';
import { invoke } from '@forge/bridge';

const App = () => {
  const [greeting, setGreeting] = useState(null);
  const [probe, setProbe] = useState(null);

  useEffect(() => {
    invoke('getText').then(setGreeting);
    invoke('probeGraph')
      .then(setProbe)
      .catch((e) => setProbe({ ok: false, reason: String(e) }));
  }, []);

  return (
    <>
      <Text>{greeting ?? 'Loading...'}</Text>
      <Heading size="small">Teamwork Graph probe</Heading>
      {probe === null ? (
        <Text>Reading Teamwork Graph...</Text>
      ) : (
        <>
          <Lozenge appearance={probe.ok ? 'success' : 'removed'}>{probe.ok ? 'reachable' : 'problem'}</Lozenge>
          <Code>{JSON.stringify(probe, null, 2)}</Code>
        </>
      )}
    </>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
