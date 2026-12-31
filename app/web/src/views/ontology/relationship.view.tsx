'use client';

// A link Silo found, as a person reads it (C.H.A.O.S, D441; CH-13, CH-111): whether it has been checked against the
// data, what the checks found, and what changed when. Anyone who sees the model may dispute a found link, which is then
// checked again before it is used; a person who may confirm the model confirms or rejects it, and that decision stands.

import { useState } from 'react';
import { Badge } from '../../components/badge.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions, TextArea, TextField } from '../../components/field.component.tsx';
import { ErrorMessage, ErrorState, Loading } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { formatRelative } from '../../utils/format.util.ts';
import { asOfWords, checkedOf, EVIDENCE_WITHHELD_WORDS, hierarchyWords, keyedElsewhere, keyFieldsOf, keyWrittenAs, KIND_WORDS, meaningWords, OUTCOME_WORDS, scoreWords } from './relationshipWords.view.ts';
import styles from './ontology.view.module.css';

const USED_BY_WORDS: Record<string, string> = {
  app: 'app', saved_view: 'saved view', object_set: 'set', automation: 'Cron', action_type: 'Action type', scenario: 'simulation',
  function: 'function', silo_object_type: 'Silo type', detector_threshold: 'detector', lens: 'lens', interface_implementation: 'interface',
};

/** The link's checks, decisions and history, with the actions the reader may take. */
export function RelationshipPanel({ patternId, title, onClose }: { patternId: string | undefined; title: string; onClose: () => void }) {
  const read = useQuery('readOntologyRelationship', patternId === undefined ? null : { params: { patternId } }, { staleMs: 10_000 });
  const say = useToast();
  const refreshes = ['listOntologyRelationships', 'readOntologyRelationship'] as const;
  const dispute = useMutation('disputeOntologyRelationship', { invalidates: refreshes });
  const decide = useMutation('decideOntologyRelationship', { invalidates: refreshes });
  const undo = useMutation('undoOntologyRelationshipChange', { invalidates: refreshes });
  const [disputing, setDisputing] = useState(false);
  const [reason, setReason] = useState('');
  // Stage 6: confirming, what the link is in the person's own words (optional).
  const [confirming, setConfirming] = useState(false);
  const [words, setWords] = useState('');
  const p = read.data?.pattern;
  const found = p !== undefined && p.origin !== 'declared_key' && p.origin !== 'person_declared';
  const checked = checkedOf(p);
  return (
    <Dialog open={patternId !== undefined} onClose={onClose} drawer size="md" title={title}
      description="How Silo knows this link: what was checked against the data, and what people decided.">
      {read.error !== undefined ? <ErrorState error={read.error} onRetry={read.refetch} /> : p === undefined ? <Loading label="Reading the link" /> : (
        <div className={styles.stack}>
          <p><Badge tone={checked.tone}>{checked.label}</Badge> <span className={styles.muted}>{checked.detail}</span></p>
          <p className={styles.mono}>{keyFieldsOf(p).holder} → {keyFieldsOf(p).target}</p>
          {keyWrittenAs(p) === null ? null : <p className={styles.muted}>{keyWrittenAs(p)}</p>}
          {keyedElsewhere(p).map((line) => <p key={line} className={styles.muted}>{line}</p>)}
          <p className={styles.muted}>{meaningWords(p)}</p>
          {scoreWords(p) === null || p.state === 'validated' || p.state === 'confirmed' ? null : <p className={styles.muted}>{scoreWords(p)}</p>}
          {asOfWords(p) === null ? null : <p className={styles.muted}>{asOfWords(p)}</p>}
          {hierarchyWords(p) === null ? null : <p className={styles.muted}>{hierarchyWords(p)}</p>}
          {p.tested !== null && p.matched !== null && p.tested > 0 ? <p className={styles.muted}>{p.matched} of {p.tested} values checked so far are keys of {p.target.object}.</p> : null}
          {p.evidenceWithheld ? <p className={styles.muted}>{EVIDENCE_WITHHELD_WORDS}</p> : null}
          <ul className={styles.plainList}>
            {read.data!.evidence.map((e) => (
              <li key={e.id}><strong>{KIND_WORDS[e.kind] ?? e.kind}: {OUTCOME_WORDS[e.outcome] ?? e.outcome}.</strong> {e.statement} <span className={styles.muted}>{formatRelative(e.createdAt)}</span></li>
            ))}
          </ul>
          {read.data!.usedBy.length > 0 ? (
            <p className={styles.muted}>Used by {read.data!.usedBy.map((u) => `${u.count} ${USED_BY_WORDS[u.kind] ?? u.kind}${u.count === 1 ? '' : 's'}`).join(', ')}. Their owners are told if it stops holding.</p>
          ) : null}
          {read.data!.history.length > 0 ? (
            <details>
              <summary>What changed</summary>
              <ul className={styles.plainList}>
                {read.data!.history.map((h, i) => <li key={i}>{h.cause} <span className={styles.muted}>{formatRelative(h.createdAt)}</span></li>)}
              </ul>
            </details>
          ) : null}
          {read.data!.undoable ? (
            <FormActions>
              <Button blocked={undo.blocked} pending={undo.pending} onClick={async () => {
                const r = await undo.run({ params: { patternId: p.id } });
                if (r.ok) say('Undone: the link is back as it was');
              }}>Undo the last decision</Button>
            </FormActions>
          ) : null}
          {undo.error !== undefined ? <ErrorMessage error={undo.error} /> : null}
          {decide.error !== undefined ? <ErrorMessage error={decide.error} /> : null}
          {dispute.error !== undefined ? <ErrorMessage error={dispute.error} /> : null}
          {found && p.state !== 'rejected' && !disputing && !confirming ? (
            <FormActions>
              <Button blocked={dispute.blocked} onClick={() => setDisputing(true)}>This link is wrong</Button>
              {p.state !== 'confirmed' ? <Button variant="primary" blocked={decide.blocked} pending={decide.pending} onClick={() => setConfirming(true)}>Confirm it</Button> : null}
              <Button blocked={decide.blocked} pending={decide.pending} onClick={async () => {
                const r = await decide.run({ params: { patternId: p.id }, body: { decision: 'reject' } });
                if (r.ok) say('Rejected: answers no longer use this link');
              }}>Reject it</Button>
            </FormActions>
          ) : null}
          {found && p.state === 'rejected' ? (
            <FormActions>
              <Button variant="primary" blocked={decide.blocked} pending={decide.pending} onClick={async () => {
                const r = await decide.run({ params: { patternId: p.id }, body: { decision: 'confirm' } });
                if (r.ok) say('Confirmed: answers use this link');
              }}>Confirm it after all</Button>
            </FormActions>
          ) : null}
          {confirming ? (
            <form onSubmit={async (event) => {
              event.preventDefault();
              const said = words.trim();
              const r = await decide.run({ params: { patternId: p.id }, body: { decision: 'confirm', ...(said === '' ? {} : { meaning: said }) } });
              if (r.ok) {
                say('Confirmed: answers use this link');
                setConfirming(false);
                setWords('');
              }
            }}>
              <TextField label={`What is it to a ${p.holder.object.replace(/_/g, ' ')} record? (optional)`} hint="In your own words: answers and the AI then describe the link this way."
                value={words} onChange={(e) => setWords(e.target.value)} maxLength={100} />
              <FormActions>
                <Button onClick={() => setConfirming(false)}>Cancel</Button>
                <Button type="submit" variant="primary" pending={decide.pending}>Confirm it</Button>
              </FormActions>
            </form>
          ) : null}
          {disputing ? (
            <form onSubmit={async (event) => {
              event.preventDefault();
              const r = await dispute.run({ params: { patternId: p.id }, body: { reason: reason.trim() } });
              if (r.ok) {
                say('Noted: Silo checks this link again before any answer uses it');
                setDisputing(false);
                setReason('');
              }
            }}>
              <TextArea label="What is wrong with it?" hint="Silo checks the link against the data again before any answer uses it." value={reason}
                onChange={(e) => setReason(e.target.value)} maxLength={500} required />
              <FormActions>
                <Button onClick={() => setDisputing(false)}>Cancel</Button>
                <Button type="submit" variant="primary" pending={dispute.pending} disabled={reason.trim() === ''}>Send</Button>
              </FormActions>
            </form>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
