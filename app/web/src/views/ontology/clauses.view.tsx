'use client';

// Clause libraries (D314): the standard clauses of each kind of document (a supply agreement, a
// non-disclosure agreement), in the organisation's own wording. Clause comparison, a detector,
// aligns each contract linked to an object with its library clause by clause, word by word, and
// raises what is missing, changed or added. A library is saved whole, against the version read.

import { useState } from 'react';
import type { Input, Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Button, IconButton } from '../../components/button.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { Checkbox, FormActions, SelectField, Switch, TextArea, TextField } from '../../components/field.component.tsx';
import { Page } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyState, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { plural } from '../../utils/format.util.ts';
import styles from './ontology.view.module.css';
import { Tutorial } from '../tutorial.view.tsx';

type Library = Output<'listClauseLibraries'>['libraries'][number];
type Clause = Library['clauses'][number];
type Configuration = Output<'listRecognitionConfigurations'>['configurations'][number];
type Detector = Output<'listRecognitionDetectors'>['detectors'][number];

/** A key from a title: lower case words joined by underscores, as findings name a clause. */
const keyOf = (title: string, taken: ReadonlySet<string>) => {
  const base = (title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'clause').replace(/^(\d)/, 'c_$1').slice(0, 50);
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
  return key;
};

function LibraryDialog({ library, onClose }: { library: Library | undefined; onClose: () => void }) {
  const say = useToast();
  const create = useMutation('createClauseLibrary', { invalidates: ['listClauseLibraries'] });
  const save = useMutation('saveClauseLibrary', { invalidates: ['listClauseLibraries', 'getClauseLibrary'] });
  const [name, setName] = useState(library?.name ?? '');
  const [kind, setKind] = useState(library?.documentKind ?? '');
  const [description, setDescription] = useState(library?.description ?? '');
  const [clauses, setClauses] = useState<Clause[]>(library?.clauses ?? [{ key: 'clause', title: '', text: '', required: true }]);
  const busy = create.pending || save.pending;
  const error = create.error ?? save.error;
  const change = (i: number, patch: Partial<Clause>) => setClauses((cs) => cs.map((c, j) => {
    if (j !== i) return c;
    const next = { ...c, ...patch };
    // A new clause's key follows its title until saved; a saved key stays, so findings keep naming it.
    if (patch.title !== undefined && !(library?.clauses.some((s) => s.key === c.key) ?? false)) next.key = keyOf(patch.title, new Set(cs.filter((_, k) => k !== i).map((x) => x.key)));
    return next;
  }));
  const move = (i: number, by: -1 | 1) => setClauses((cs) => {
    const j = i + by;
    if (j < 0 || j >= cs.length) return cs;
    const out = [...cs];
    [out[i], out[j]] = [out[j]!, out[i]!];
    return out;
  });
  const ready = name.trim() !== '' && kind.trim() !== '' && clauses.length > 0 && clauses.every((c) => c.title.trim() !== '' && c.text.trim() !== '');
  return (
    <Dialog open onClose={onClose} title={library === undefined ? 'New clause library' : `Edit ${library.name}`} size="lg" busy={busy}
      description="The standard clauses of one kind of document, in your own wording. Contracts are compared with them clause by clause, word by word.">
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        const body: Input<'createClauseLibrary'>['body'] = { name: name.trim(), documentKind: kind.trim(), description: description.trim(), clauses };
        const r = library === undefined
          ? await create.run({ body })
          : await save.run({ params: { libraryId: library.id }, body: { ...body, lockVersion: library.lockVersion } });
        if (r.ok) {
          say(library === undefined ? 'Clause library made' : 'Clause library saved');
          onClose();
        }
      }}>
        <TextField label="Name" required value={name} onChange={(e) => setName(e.target.value)} />
        <TextField label="Kind of document" required value={kind} onChange={(e) => setKind(e.target.value)} hint="Such as Supply agreement or Non-disclosure agreement." />
        <TextArea label="Description" value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
        <fieldset className={styles.choices}>
          <legend>Its clauses, in order</legend>
          {clauses.map((c, i) => (
            <div key={i} className={styles.stack} data-grow-host="">
              <div className={styles.row}>
                <TextField label={`Clause ${i + 1} title`} required value={c.title} onChange={(e) => change(i, { title: e.target.value })} />
                <span className={styles.mono}>{c.key}</span>
                <Checkbox label="A contract must have it" checked={c.required} onChange={(e) => change(i, { required: e.target.checked })} />
                <IconButton size="sm" icon="chevronUp" label={`Move clause ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)} />
                <IconButton size="sm" icon="chevronDown" label={`Move clause ${i + 1} down`} disabled={i === clauses.length - 1} onClick={() => move(i, 1)} />
                <IconButton size="sm" icon="trash" label={`Remove clause ${i + 1}`} disabled={clauses.length === 1} onClick={() => setClauses((cs) => cs.filter((_, j) => j !== i))} />
              </div>
              <TextArea label={`Clause ${i + 1} wording`} hideLabel required value={c.text} rows={3} onChange={(e) => change(i, { text: e.target.value })} />
            </div>
          ))}
          <Button size="sm" icon="plus" onClick={() => setClauses((cs) => [...cs, { key: keyOf('clause', new Set(cs.map((x) => x.key))), title: '', text: '', required: true }])}>Add a clause</Button>
        </fieldset>
        {error !== undefined ? <ErrorMessage error={error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={busy} disabled={!ready}>{library === undefined ? 'Make it' : 'Save'}</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

/** A library edited as it stands now (read again, so it is saved against its latest version). */
function EditLibrary({ libraryId, onClose }: { libraryId: string; onClose: () => void }) {
  const read = useQuery('getClauseLibrary', { params: { libraryId } }, { staleMs: 0 });
  if (read.data === undefined) return read.error !== undefined ? <Dialog open onClose={onClose} title="The clause library" size="sm"><ErrorMessage error={read.error} /></Dialog> : null;
  return <LibraryDialog key={`${read.data.id}:${read.data.lockVersion}`} library={read.data} onClose={onClose} />;
}

/** /ontology/clauses/: the organisation's clause libraries. */
export function ClauseLibraries() {
  const [archived, setArchived] = useState(false);
  const list = useQuery('listClauseLibraries', { query: { archived: archived ? 'true' : 'false' } }, { keepPrevious: true });
  const archive = useMutation('archiveClauseLibrary', { invalidates: ['listClauseLibraries'] });
  const [editing, setEditing] = useState<Library | 'new' | undefined>();
  const [archiving, setArchiving] = useState<Library | undefined>();
  usePageContext({ scope: { kind: 'page', page: 'ontology' }, scopeLabel: 'Clause libraries' });
  return (
    <Page title="Clause libraries" crumbs={[{ label: 'Organisation model' }]}
      description="The standard clauses of each kind of document. The clause comparison detector raises a contract that leaves one out, changes one or adds one."
      actions={<Button variant="primary" icon="plus" onClick={() => setEditing('new')}>New clause library</Button>}>
      <div className={styles.stack} data-grow-host="">
        <Switch label="Archived ones" checked={archived} onChange={setArchived} />
        <QueryView query={list} what="Clause libraries" isEmpty={(d) => d.libraries.length === 0}
          empty={archived
            ? <EmptyState icon="document" title="None archived">Archived libraries are kept here.</EmptyState>
            : <Tutorial of="ontology.clauses" icon="document" title="No clause library yet" action={<Button size="sm" variant="primary" icon="plus" onClick={() => setEditing('new')}>New clause library</Button>}>Make one for each kind of contract you check, then switch clause comparison on for the type the contracts are linked to.</Tutorial>}>
          {(d) => (
            <DataTable label="Clause libraries" rows={d.libraries} rowKey={(l) => l.id} columns={[
              { id: 'name', header: 'Library', primary: true, cell: (l) => <span className={styles.stackTight}>{l.name}<span className={styles.muted}>{l.documentKind}</span></span> },
              { id: 'clauses', header: 'Clauses', width: 'sm', align: 'end', cell: (l) => `${l.clauses.length}${l.clauses.some((c) => !c.required) ? ` (${l.clauses.filter((c) => !c.required).length} optional)` : ''}` },
              { id: 'version', header: 'Version', width: 'sm', align: 'end', cell: (l) => String(l.lockVersion) },
              { id: 'saved', header: 'Saved', width: 'sm', cell: (l) => <Time value={l.updatedAt} /> },
              { id: 'act', header: <span className="visually-hidden">Act</span>, width: 'md', align: 'end', cell: (l) => (l.archivedAt !== null ? <Badge>Archived</Badge> : (
                <span className={styles.row}>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(l)}>Edit</Button>
                  <Button size="sm" variant="ghost" blocked={archive.blocked} onClick={() => setArchiving(l)}>Archive</Button>
                </span>
              )) },
            ]} />
          )}
        </QueryView>
      </div>
      {editing === 'new' ? <LibraryDialog library={undefined} onClose={() => setEditing(undefined)} /> : null}
      {editing !== undefined && editing !== 'new' ? <EditLibrary libraryId={editing.id} onClose={() => setEditing(undefined)} /> : null}
      <ConfirmDialog done={`${archiving?.name ?? 'The library'} archived`} open={archiving !== undefined} onClose={() => setArchiving(undefined)} title={`Archive ${archiving?.name ?? ''}?`} confirmLabel="Archive"
        onConfirm={() => archive.run({ params: { libraryId: archiving!.id } })}>
        <p>Clause comparison stops comparing against it: a type configured with it is not configured until it names another. Its findings stay.</p>
      </ConfirmDialog>
    </Page>
  );
}

/** Clause comparison (D314) on a type: its library, how alike a clause must be, and whether added clauses are raised. */
export function ClauseDialog({ typeId, typePlural, detector, configuration, onClose }: {
  typeId: string; typePlural: string; detector: Detector; configuration: Configuration | undefined; onClose: () => void;
}) {
  const say = useToast();
  const libraries = useQuery('listClauseLibraries', { query: { archived: 'false' } });
  const configure = useMutation('configureRecognitionDetector', { invalidates: ['listRecognitionConfigurations'] });
  const saved = configuration?.clauses ?? undefined;
  const [libraryId, setLibraryId] = useState(saved?.libraryId ?? '');
  const [alike, setAlike] = useState(String(Math.round((saved?.changedBelow ?? 1) * 100)));
  const [raiseAdded, setRaiseAdded] = useState(saved?.raiseAdded ?? true);
  return (
    <Dialog open onClose={onClose} title={`${detector.name} on ${typePlural}`} size="md" busy={configure.pending} description={detector.description}>
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        const r = await configure.run({ params: { objectTypeId: typeId, detector: detector.key }, body: {
          clauses: { libraryId, changedBelow: Math.min(1, Math.max(0.5, Number(alike) / 100)), raiseAdded },
          enabled: true, ...(configuration !== undefined ? { version: configuration.version } : {}),
        } });
        if (r.ok) {
          say(`${detector.name} configured and on`);
          onClose();
        }
      }}>
        <p className={styles.muted}>It reads the documents linked to each of these objects (through a media set), as the person running it may open them.</p>
        <SelectField label="Compare with" required value={libraryId} placeholder={libraries.data === undefined ? 'Listing…' : 'Choose a clause library'} onChange={(e) => setLibraryId(e.target.value)}
          options={(libraries.data?.libraries ?? []).map((l) => ({ value: l.id, label: `${l.name} (${plural(l.clauses.length, 'clause')})` }))}
          hint="Libraries are kept under Ontology, Clause libraries." />
        <TextField label="A clause counts as changed below this likeness (%)" type="number" min={50} max={100} value={alike} onChange={(e) => setAlike(e.target.value)}
          hint="100 raises any word that differs; lower lets small changes pass. Likeness is the share of words the clause and its standard have in common." />
        <Checkbox label="Raise clauses the library has nothing like" checked={raiseAdded} onChange={(e) => setRaiseAdded(e.target.checked)} />
        {libraries.error !== undefined ? <ErrorMessage error={libraries.error} /> : null}
        {configure.error !== undefined ? <ErrorMessage error={configure.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={configure.pending} blocked={configure.blocked} disabled={libraryId === ''}>Save and switch on</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}
