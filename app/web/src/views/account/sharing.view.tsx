'use client';

// Sharing and proposing (each person's own model, stage 6; docs/siloPersonalModel.doc.md): a calculation or metric of
// theirs shared with a colleague, who copies it into their own model; a source of their own data shared, which the
// colleague reads as it is; what was shared with them; and a metric proposed to the organisation by the usual proposal.

import Link from 'next/link';
import { useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField } from '../../components/field.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { typeHref } from '../../navigation/links.navigation.ts';
import { useWorkspace } from '../../shell/context.shell.tsx';
import styles from './account.view.module.css';

export type Shareable = { kind: 'calculation' | 'metric' | 'source'; id: string; name: string };
type WithMe = Output<'listMyShares'>['withMe'][number];

const KIND_WORDS: Record<Shareable['kind'], string> = { calculation: 'Calculation', metric: 'Metric', source: 'Your own data' };

/** Shares one element with colleagues, and stops sharing it: who has it now, and someone more. */
export function ShareDialog({ element, onClose }: { element: Shareable; onClose: () => void }) {
  const say = useToast();
  const people = useDirectory();
  const me = useWorkspace().session.membershipId;
  const shares = useQuery('listMyShares', {});
  const invalidates = ['listMyShares'] as const;
  const shareElement = useMutation('shareMyElement', { invalidates });
  const shareSource = useMutation('shareMySource', { invalidates: [...invalidates, 'readVocabulary'] });
  const stopElement = useMutation('removeMyShare', { invalidates });
  const stopSource = useMutation('unshareMySource', { invalidates });
  const [chosen, setChosen] = useState('');
  const current = (shares.data?.made ?? []).filter((x) => x.elementKind === element.kind && x.elementId === element.id);
  const holding = new Set(current.map((x) => x.sharedWith));
  const others = people.members.filter((m) => m.membershipId !== me && !holding.has(m.membershipId));
  const error = shareElement.error ?? shareSource.error ?? stopElement.error ?? stopSource.error;
  const share = async () => {
    const outcome = element.kind === 'source'
      ? await shareSource.run({ params: { sourceId: element.id }, body: { membershipId: chosen } })
      : await shareElement.run({ body: { elementKind: element.kind, elementId: element.id, membershipId: chosen } });
    if (!outcome.ok) return;
    say(element.kind === 'source' ? `${people.nameOf(chosen)} reads ${element.name} now` : `${people.nameOf(chosen)} can add ${element.name} to their own model`);
    setChosen('');
  };
  const stop = async (share: { id: string; sharedWith: string }) => {
    const outcome = element.kind === 'source'
      ? await stopSource.run({ params: { sourceId: element.id, membershipId: share.sharedWith } })
      : await stopElement.run({ params: { shareId: share.id } });
    if (outcome.ok) say(element.kind === 'source' ? `${people.nameOf(share.sharedWith)} no longer reads ${element.name}` : `No longer shared with ${people.nameOf(share.sharedWith)}; a copy they made stays theirs`);
  };
  return (
    <Dialog open onClose={onClose} title={`Share ${element.name}`} busy={shareElement.pending || shareSource.pending}
      description={element.kind === 'source'
        ? 'Whoever you share it with reads it as it is, in Ask and Explore, until you stop. Nobody else does, administrators included.'
        : 'Whoever you share it with can add a copy to their own model, theirs to change. Stopping leaves copies made as they are.'}>
      <div className={styles.stack}>
        {current.length > 0 ? (
          <DataTable label="Shared with" rows={current} rowKey={(x) => x.id} columns={[
            { id: 'who', header: 'Shared with', primary: true, cell: (x) => people.nameOf(x.sharedWith) },
            { id: 'when', header: 'Since', cell: (x) => <Time value={x.createdAt} /> },
            { id: 'act', header: <span className="visually-hidden">Stop</span>, align: 'end', cell: (x) => (
              <Button size="sm" variant="ghost" onClick={() => void stop(x)}>Stop sharing</Button>
            ) },
          ]} />
        ) : <EmptyNote>Not shared with anyone yet.</EmptyNote>}
        <SelectField label="Share with" value={chosen} onChange={(e) => setChosen(e.target.value)} placeholder="Choose a colleague"
          options={others.map((m) => ({ value: m.membershipId, label: m.displayName }))} />
        {error !== undefined ? <ErrorMessage error={error} /> : null}
        <FormActions>
          <Button variant="ghost" onClick={onClose}>Done</Button>
          <Button variant="primary" disabled={chosen === ''} pending={shareElement.pending || shareSource.pending} onClick={() => void share()}>Share</Button>
        </FormActions>
      </div>
    </Dialog>
  );
}

/** Proposes a metric of theirs to the organisation, after saying what that means. */
export function ProposeDialog({ metric, onClose }: { metric: { id: string; name: string }; onClose: () => void }) {
  const say = useToast();
  const propose = useMutation('proposeMyMetric', { invalidates: ['readMyModel'] });
  return (
    <Dialog open onClose={onClose} title={`Propose ${metric.name} to the organisation?`} size="sm" busy={propose.pending}
      description="It becomes a proposal to add it to your organisation's model, decided by someone who approves changes to it. Until then it stays yours; once it is added, yours gives way to the organisation's, and you keep calling it what you do."
      footer={(
        <FormActions>
          <Button variant="ghost" onClick={onClose}>Not now</Button>
          <Button variant="primary" pending={propose.pending} onClick={() => void propose.run({ params: { metricId: metric.id } }).then((r) => {
            if (!r.ok) return;
            say(`${metric.name} is proposed to the organisation: someone who approves changes to its model decides it`);
            onClose();
          })}>Propose it</Button>
        </FormActions>
      )}>
      {propose.error !== undefined ? <ErrorMessage error={propose.error} /> : null}
    </Dialog>
  );
}

/** What colleagues shared with them: a calculation or metric to add to their model, a source they read now. */
export function SharedWithYou() {
  const say = useToast();
  const people = useDirectory();
  const { lookup } = useVocabulary();
  const shares = useQuery('listMyShares', {});
  const copy = useMutation('copySharedElement', { invalidates: ['readMyModel', 'readVocabulary', 'measureOntologyMetrics'] });
  return (
    <Section title="Shared with you" description="Calculations and metrics colleagues shared, to add to your own model as copies of your own; and their own data they let you read.">
      <QueryView query={shares} what="Shared with you" isEmpty={(d) => d.withMe.length === 0} empty={<EmptyNote>Nothing has been shared with you.</EmptyNote>}>
        {(d) => (
          <DataTable label="Shared with you" rows={d.withMe} rowKey={(x) => x.id} columns={[
            { id: 'name', header: 'What', primary: true, cell: (x: WithMe) => (x.elementKind === 'source' && x.usable && x.objectTypeId !== null
              ? <Link href={typeHref(x.objectTypeId) as never}>{lookup?.typeName(x.objectTypeId, true) ?? x.name}</Link> : x.name) },
            { id: 'kind', header: 'Kind', width: 'sm', cell: (x) => (x.elementKind === 'source' ? 'Their own data' : KIND_WORDS[x.elementKind]) },
            { id: 'from', header: 'From', cell: (x) => people.nameOf(x.from) },
            { id: 'says', header: 'What it is', cell: (x) => (x.usable ? x.says ?? '—' : <span className={styles.muted}>{x.why}</span>) },
            { id: 'act', header: <span className="visually-hidden">Add to your model</span>, align: 'end', cell: (x) => (x.elementKind === 'source'
              ? <span className={styles.muted}>{x.usable ? 'Yours to read' : ''}</span>
              : <Button size="sm" variant="ghost" disabled={!x.usable} pending={copy.pending}
                onClick={() => void copy.run({ params: { shareId: x.id } }).then((r) => r.ok && say(`${r.data.name} is in your own model now, yours to change`))}>Add to my model</Button>) },
          ]} />
        )}
      </QueryView>
      {copy.error !== undefined ? <ErrorMessage error={copy.error} /> : null}
    </Section>
  );
}
