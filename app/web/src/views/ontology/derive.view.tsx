'use client';

// Derive (spec 22): object types and links drafted from what a connection holds: its declared
// schema and keys, field names, concept templates, field profiles and, where it helps, value
// overlap with types that exist. Nothing is decided here: derivation makes a proposal on its own
// branch, each decision with its confidence and evidence, for a person to accept, correct or
// reject. Profiling first gives derivation the fields' shapes, counts only.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Checkbox, FormActions, SelectField } from '../../components/field.component.tsx';
import { Page, Panel, Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, EmptyState, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { formatNumber, plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import styles from './ontology.view.module.css';
import { Tutorial } from '../tutorial.view.tsx';

export function Derive() {
  const say = useToast();
  const router = useRouter();
  const [params, set] = useParams();
  const connections = useQuery('listConnections', { query: { limit: 500 } });
  const usable = (connections.data?.connections ?? []).filter((c) => c.status === 'active' || c.status === 'verified');
  const connectionId = params.get('connection') ?? usable[0]?.id;
  const profiles = useQuery('listOntologyFieldProfiles', connectionId === undefined ? null : { params: { connectionId }, query: {} });
  const profile = useMutation('profileOntologyConnection', { invalidates: ['listOntologyFieldProfiles'] });
  const derive = useMutation('startOntologyDerivation', { invalidates: ['listOntologyProposals', 'listOntologyBranches'] });
  const [useProfiles, setUseProfiles] = useState(true);
  const [overlap, setOverlap] = useState(true);
  usePageContext({ scope: { kind: 'page', page: 'ontology' }, scopeLabel: 'Derive types' });
  const objects = [...new Set((profiles.data?.profiles ?? []).map((p) => p.sourceObject))];
  // A draft from this system already waiting is the one to finish: drafting again proposes its types a second time
  // (the UI walkthrough: a second "Derived from gmail" proposed Labels again beside the first).
  const open = useQuery('listOntologyProposals', { query: { status: 'open', limit: 50 } });
  const waiting = connectionId === undefined ? undefined : (open.data?.proposals ?? []).find((p) => p.origin === 'derivation' && p.sourceConnectionId === connectionId);
  return (
    <Page title="Turn a system into object types" description="Silo drafts object types (suppliers, orders, messages…) and how they link from what a connected system holds. Once someone has reviewed and applied them, people can find, query and ask about them."
      crumbs={[{ label: 'Organisation model' }]}>
      <QueryView query={connections} what="Connections" isEmpty={() => usable.length === 0}
        empty={<Tutorial of="ontology.derive" icon="plug" title="No connected system yet">Connect a system first: Silo drafts object types from what it reads.</Tutorial>}>
        {() => (
          <div className={styles.stack} data-grow-host="">
            <SelectField label="The system" value={connectionId ?? ''} onChange={(e) => set({ connection: e.target.value })} options={usable.map((c) => ({ value: c.id, label: c.name }))} />
            {waiting !== undefined ? (
              <Banner tone="warn" title="A draft from this system is already waiting">
                <Link href={hrefWith('/ontology/proposals/', { proposal: waiting.id })}>{waiting.title}</Link>, {waiting.status === 'approved' ? 'approved and waiting to be applied' : 'waiting for review'}.
                {' '}Finish that one ({waiting.status === 'approved' ? 'apply it' : 'decide, approve and apply it'}), or withdraw it first: drafting again proposes the same types a second time.
              </Banner>
            ) : null}
            <Section title="Its fields (optional)" description="Look at each field's shape first, counts only: how many values, how many different, how many empty. Silo uses this to name and type the drafts better."
              actions={connectionId !== undefined ? <Button icon="refresh" pending={profile.pending} blocked={profile.blocked} onClick={async () => {
                const r = await profile.run({ params: { connectionId }, body: {} }, { timeoutMs: 120_000 });
                if (r.ok) say(`Looked at the fields of ${plural(r.data.profiled.length, 'object')}${r.data.failed.length > 0 ? `; ${r.data.failed.length} could not be read` : ''}`);
              }}>Look at its fields</Button> : undefined}>
              {profile.data !== undefined && profile.data.failed.length > 0 ? <Banner tone="warn">Not read: {profile.data.failed.map((f) => `${f.object} (${f.code})`).join(', ')}.</Banner> : null}
              {profile.error !== undefined ? <ErrorMessage error={profile.error} /> : null}
              <QueryView query={profiles} what="Profiles" isEmpty={(d) => d.profiles.length === 0} empty={<EmptyNote>Not looked at yet: Look at its fields, or go straight to drafting.</EmptyNote>}>
                {(d) => (
                  <>
                    <p className={styles.muted}>{plural(objects.length, 'object')}, {plural(d.profiles.length, 'field')}.</p>
                    <DataTable label="Field profiles" rows={d.profiles} rowKey={(p) => `${p.sourceObject}.${p.fieldPath}`} dense columns={[
                      { id: 'field', header: 'Field', primary: true, sortValue: (p) => `${p.sourceObject}.${p.fieldPath}`, cell: (p) => <span className={styles.mono}>{p.sourceObject}.{p.fieldPath}</span> },
                      { id: 'rows', header: 'Rows', width: 'sm', align: 'end', cell: (p) => formatNumber(p.rowCount) },
                      { id: 'distinct', header: 'Distinct', width: 'sm', align: 'end', cell: (p) => (p.distinctCount === null ? '—' : formatNumber(p.distinctCount)) },
                      { id: 'empty', header: 'Empty', width: 'sm', align: 'end', cell: (p) => formatNumber(p.nullCount + p.emptyCount) },
                      { id: 'fit', header: 'Fits its type', width: 'sm', align: 'end', cell: (p) => (p.rowCount === 0 ? '—' : `${Math.round((p.typeConformanceCount / p.rowCount) * 100)}%`) },
                      { id: 'at', header: 'Profiled', width: 'sm', cell: (p) => <Time value={p.profiledAt} /> },
                    ]} />
                  </>
                )}
              </QueryView>
            </Section>
            <Panel>
              <div className={styles.stack} data-grow-host="">
                <Checkbox label="Use what its fields look like" checked={useProfiles} onChange={() => setUseProfiles(!useProfiles)} hint="Better names, types and identifiers, from the shapes above." />
                <Checkbox label="Check whether it holds more of a type you have" checked={overlap} onChange={() => setOverlap(!overlap)}
                  hint="For example the same customers as another system: Silo compares a sample of identifiers in memory and stores none of them." />
                <p className={styles.muted}>Drafting makes a proposal: you, or anyone else who may confirm model changes, then review each draft and apply them. A super admin can ask for a second person to review what is drafted from a system, on its connection's Access tab.</p>
                {derive.error !== undefined ? <ErrorMessage error={derive.error} /> : null}
                <FormActions>
                  <Button variant="primary" icon="sparkle" pending={derive.pending} blocked={derive.blocked} disabled={connectionId === undefined} onClick={async () => {
                    const r = await derive.run({ body: { connectionId: connectionId!, profile: useProfiles, overlap } }, { timeoutMs: 180_000 });
                    if (r.ok) {
                      say(`Drafted ${plural(r.data.decisions.length, 'object type or link', 'object types and links')}: now waiting for review`);
                      router.push(hrefWith('/ontology/proposals/', { proposal: r.data.id }) as never);
                    }
                  }}>Draft object types</Button>
                </FormActions>
              </div>
            </Panel>
          </div>
        )}
      </QueryView>
    </Page>
  );
}
