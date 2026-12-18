'use client';

// Proof that can be re-run (C.H.A.O.S stage 8, ENG-644; CH-110), under "Where it came from": how each link an answer
// followed was checked (the test, what it covered and what it found), and each one checked again now, beside then, with
// what changed said. Counts and words, never a value.

import { useState } from 'react';
import { Button } from '../components/button.component.tsx';
import { ErrorMessage } from '../components/states.component.tsx';
import { useMutation } from '../data/query.data.ts';
import type { Result } from './structure.result.ts';
import { evidenceIdsOf, proofWords } from './links.result.ts';

export function LinkProof({ result }: { result: Pick<Result, 'lineage'> }) {
  const ids = evidenceIdsOf(result);
  const prove = useMutation('proveOntologyRelationships');
  const retest = useMutation('retestOntologyRelationships');
  const [shown, setShown] = useState(false);
  if (ids.length === 0) return null;
  return (
    <div>
      {!shown ? (
        <Button onClick={async () => { const r = await prove.run({ body: { evidenceIds: ids.slice(0, 64) } }); if (r.ok) setShown(true); }} pending={prove.pending}>How each link was checked</Button>
      ) : null}
      {prove.data !== undefined && shown ? (
        <>
          <ul>{prove.data.items.map((i) => <li key={i.evidenceId}>{proofWords(i)}</li>)}</ul>
          <p>{prove.data.replay.reason}</p>
          <Button onClick={() => retest.run({ body: { evidenceIds: ids.slice(0, 8) } })} pending={retest.pending}>Check these links again now</Button>
        </>
      ) : null}
      {retest.data !== undefined ? (
        <ul>
          {retest.data.links.map((l) => (
            <li key={l.patternId}>
              {l.holder.object}.{l.holder.field} → {l.target.object}.{l.target.field}: {l.differences.length === 0 ? `found the same as then (${l.now?.statement ?? ''})` : l.differences.join('; ')}
            </li>
          ))}
        </ul>
      ) : null}
      {prove.error !== undefined ? <ErrorMessage error={prove.error} /> : null}
      {retest.error !== undefined ? <ErrorMessage error={retest.error} /> : null}
    </div>
  );
}
