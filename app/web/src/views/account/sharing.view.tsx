'use client';

// Sharing and proposing (each person's own model, stage 6; docs/siloPersonalModel.doc.md): a calculation or metric of
// theirs shared with a colleague, a team or everyone, who may copy it into their own model; a source of their own data
// shared, which they read as it is; what was shared with them, and how; and a metric proposed to the organisation by the
// usual proposal.

import Link from 'next/link';
import { useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions } from '../../components/field.component.tsx';
import { ShareDialog as GenericShareDialog, type Grantee, type Share } from '../../components/share.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { typeHref } from '../../navigation/links.navigation.ts';
import styles from './account.view.module.css';

export type Shareable = { kind: 'calculation' | 'metric' | 'source'; id: string; name: string };
type WithMe = Output<'listMyShares'>['withMe'][number];

const KIND_WORDS: Record<Shareable['kind'], string> = { calculation: 'Calculation', metric: 'Metric', source: 'Your own data' };

/**
 * Shares one element with a colleague, a team or everyone in the organisation, and stops sharing it, through the share
 * dialog views and workbooks use: who may be named is the organisation's sharing policy, and its refusal is shown.
 */
export function ShareDialog({ element, onClose }: { element: Shareable; onClose: () => void }) {
  const shares = useQuery('listMyShares', {});
  const invalidates = ['listMyShares'] as const;
  const shareElement = useMutation('shareMyElement', { invalidates });
  const shareSource = useMutation('shareMySource', { invalidates: [...invalidates, 'readVocabulary'] });
  const stopElement = useMutation('removeMyShare', { invalidates });
  const stopSource = useMutation('unshareMySource', { invalidates });
  const source = element.kind === 'source';
  const current = shares.data?.made.filter((x) => x.elementKind === element.kind && x.elementId === element.id).map((x): Share<'use'> => ({
    id: x.id, grantee: x.to, access: 'use', createdAt: x.createdAt,
    note: x.state === 'forbidden_by_policy' ? 'your organisation\'s sharing policy stops this share giving anything now' : undefined,
  }));
  return (
    <GenericShareDialog<'use'> open onClose={onClose} title={`Share ${element.name}`}
      what={source ? `your own data "${element.name}" (they read it as it is, until you stop; nobody else does, administrators included)`
        : `your ${element.kind} "${element.name}" (they may add a copy to their own model, theirs to change; stopping leaves copies made as they are)`}
      access={[{ value: 'use', label: source ? 'Read it as it is' : 'Add a copy to their own model' }]}
      shares={current}
      onShare={(to) => (source
        ? shareSource.run({ params: { sourceId: element.id }, body: { to } })
        : shareElement.run({ body: { elementKind: element.kind as 'calculation' | 'metric', elementId: element.id, to } }))}
      onRevoke={(shareId) => (source ? stopSource.run({ params: { sourceId: element.id, shareId } }) : stopElement.run({ params: { shareId } }))} />
  );
}

/** Something of theirs that may be proposed to the organisation. */
export type Proposable = { kind: 'metric' | 'calculation' | 'name' | 'set'; id: string; name: string };

/** What becomes of each kind once its proposal is merged, in words. */
const BECOMES: Record<Proposable['kind'], string> = {
  metric: 'a metric of your organisation\'s, measured the same way for everyone who may see what it measures',
  calculation: 'a property of your organisation\'s, worked out the same way for everyone who may see what it reads',
  name: 'what everyone in your organisation sees it called',
  set: 'a yes-or-no property of your organisation\'s: whether each meets the set\'s conditions, for everyone who may see what they read',
};

/** Proposes something of theirs to the organisation, after saying what that means. */
export function ProposeDialog({ element, onClose }: { element: Proposable; onClose: () => void }) {
  const say = useToast();
  const options = { invalidates: ['readMyModel'] } as const;
  const metric = useMutation('proposeMyMetric', options);
  const calculation = useMutation('proposeMyCalculation', options);
  const name = useMutation('proposeMyName', options);
  const set = useMutation('proposeMySet', options);
  const pending = metric.pending || calculation.pending || name.pending || set.pending;
  const error = metric.error ?? calculation.error ?? name.error ?? set.error;
  const run = () => (element.kind === 'metric' ? metric.run({ params: { metricId: element.id } })
    : element.kind === 'calculation' ? calculation.run({ params: { calculationId: element.id } })
      : element.kind === 'name' ? name.run({ params: { nameId: element.id } }) : set.run({ params: { setId: element.id } }));
  return (
    <Dialog open onClose={onClose} title={`Propose ${element.name} to the organisation?`} size="sm" busy={pending}
      description={`It becomes a proposal to make it ${BECOMES[element.kind]}, decided by someone who approves changes to your organisation's model. Until then it stays yours; once it is added, yours gives way to the organisation's${element.kind === 'name' ? '' : ', and you keep calling it what you do'}.`}
      footer={(
        <FormActions>
          <Button variant="ghost" onClick={onClose}>Not now</Button>
          <Button variant="primary" pending={pending} onClick={() => void run().then((r) => {
            if (!r.ok) return;
            say(`${element.name} is proposed to the organisation: someone who approves changes to its model decides it`);
            onClose();
          })}>Propose it</Button>
        </FormActions>
      )}>
      {error !== undefined ? <ErrorMessage error={error} /> : null}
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
  const via = (g: Grantee) => (g.kind === 'membership' ? 'You' : g.kind === 'scope' ? `Your team, ${people.scopeName(g.scopeId)}` : 'Everyone in the organisation');
  return (
    <Section title="Shared with you" description="Calculations and metrics colleagues shared, to add to your own model as copies of your own; and their own data they let you read.">
      <QueryView query={shares} what="Shared with you" isEmpty={(d) => d.withMe.length === 0} empty={<EmptyNote>Nothing has been shared with you.</EmptyNote>}>
        {(d) => (
          <DataTable label="Shared with you" rows={d.withMe} rowKey={(x) => x.id} columns={[
            { id: 'name', header: 'What', primary: true, cell: (x: WithMe) => (x.elementKind === 'source' && x.usable && x.objectTypeId !== null
              ? <Link href={typeHref(x.objectTypeId) as never}>{lookup?.typeName(x.objectTypeId, true) ?? x.name}</Link> : x.name) },
            { id: 'kind', header: 'Kind', width: 'sm', cell: (x) => (x.elementKind === 'source' ? 'Their own data' : KIND_WORDS[x.elementKind]) },
            { id: 'from', header: 'From', cell: (x) => people.nameOf(x.from) },
            { id: 'via', header: 'Shared with', cell: (x) => via(x.via) },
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
