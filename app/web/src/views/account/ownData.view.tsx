'use client';

// Their own data (their own model, stage 5; docs/siloPersonalModel.doc.md): a spreadsheet of theirs becomes a kind of
// thing they alone see, in Ask, Explore and Home. Kept in a Silo of theirs under a marking only they hold: administrators
// see that it exists, its size and when it was last read, never its rows. A newer file replaces its rows; removed, it is
// seen by nobody at once and deleted: a spreadsheet's rows and files purged, a system of theirs disconnected.

import Link from 'next/link';
import { useRef, useState, type FormEvent } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FileField, FormActions, RadioGroup, TextField } from '../../components/field.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { typeHref } from '../../navigation/links.navigation.ts';
import { base64Of, ONE_REQUEST } from '../files/transfer.view.ts';
import styles from './account.view.module.css';

type Source = Output<'listMySources'>['sources'][number];
const ACCEPT = '.csv,.tsv,.xlsx,.xls';
const SPREADSHEET = /\.(csv|tsv|xlsx|xls)$/i;

export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** The file chosen, checked before it is sent: a spreadsheet, within one request. */
function chosenFile(input: HTMLInputElement | null): File | string {
  const file = input?.files?.[0];
  if (file === undefined) return 'Choose a spreadsheet';
  if (!SPREADSHEET.test(file.name)) return 'Choose a spreadsheet: a .csv, .tsv, .xlsx or .xls file';
  if (file.size > ONE_REQUEST) return `Choose a file up to ${sizeText(ONE_REQUEST)}`;
  return file;
}

function AddFileDialog({ onClose }: { onClose: () => void }) {
  const say = useToast();
  const add = useMutation('addMyFile', { invalidates: ['listMySources', 'readVocabulary', 'readMyModel'] });
  const input = useRef<HTMLInputElement | null>(null);
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<string | undefined>();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const file = chosenFile(input.current);
    if (typeof file === 'string') return setProblem(file);
    setProblem(undefined);
    const outcome = await add.run({ body: { name: name.trim(), filename: file.name, contentBase64: await base64Of(file) } });
    if (!outcome.ok) return;
    if (outcome.data.status === 'failed') setProblem(`It was kept, but ${outcome.data.failure ?? 'it could not be read'}. Remove it, or replace it with a file that reads.`);
    else {
      say(`${outcome.data.name} is yours to ask about and explore, seen by you alone`);
      onClose();
    }
  };
  return (
    <Dialog open onClose={onClose} title="Add your own data" busy={add.pending}
      description="A spreadsheet becomes a kind of thing you alone see: ask about it, explore it and add your own calculations to it. Kept in your organisation's store, seen by nobody else, administrators included, until you share it.">
      <form onSubmit={(event) => void submit(event)} aria-label="Add your own data">
        <TextField label="What is one row?" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)}
          hint="Your name for it, one of them: Budget line, Customer visit. Ask understands it by this name." />
        <FileField label="Spreadsheet" required accept={ACCEPT} inputRef={input} hint={`A .csv, .tsv, .xlsx or .xls file, up to ${sizeText(ONE_REQUEST)}. Its first row names the columns.`} />
        {problem !== undefined ? <ErrorMessage error={problem} /> : null}
        {add.error !== undefined ? <ErrorMessage error={add.error} /> : null}
        <FormActions>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={add.pending} disabled={name.trim() === ''}>Add it</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function ReplaceFileDialog({ source, onClose }: { source: Source; onClose: () => void }) {
  const say = useToast();
  const replace = useMutation('replaceMyFile', { invalidates: ['listMySources', 'readVocabulary'] });
  const input = useRef<HTMLInputElement | null>(null);
  const [problem, setProblem] = useState<string | undefined>();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const file = chosenFile(input.current);
    if (typeof file === 'string') return setProblem(file);
    setProblem(undefined);
    const outcome = await replace.run({ params: { sourceId: source.id }, body: { filename: file.name, contentBase64: await base64Of(file) } });
    if (!outcome.ok) return;
    if (outcome.data.status === 'failed') setProblem(`${outcome.data.failure ?? 'It could not be read'}.`);
    else {
      say(`${source.name}: its rows are now the newer file's`);
      onClose();
    }
  };
  return (
    <Dialog open onClose={onClose} title={`A newer ${source.name.toLowerCase()} file`} busy={replace.pending}
      description="Its rows replace the ones read before. Keep the same columns, so your questions and calculations read as they did.">
      <form onSubmit={(event) => void submit(event)} aria-label="Replace with a newer file">
        <FileField label="Spreadsheet" required accept={ACCEPT} inputRef={input} />
        {problem !== undefined ? <ErrorMessage error={problem} /> : null}
        {replace.error !== undefined ? <ErrorMessage error={replace.error} /> : null}
        <FormActions>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={replace.pending}>Replace</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function RemoveDialog({ source, onClose }: { source: Source; onClose: () => void }) {
  const say = useToast();
  const remove = useMutation('removeMySource', { invalidates: ['listMySources', 'readVocabulary'] });
  return (
    <Dialog open onClose={onClose} title={`Remove ${source.name}?`} size="sm" busy={remove.pending}
      description={source.kind === 'file'
        ? 'It leaves your model at once, nobody sees it from then on, you included, and its rows and files are deleted from your organisation\'s store. Anyone you shared it with loses it too. This cannot be undone.'
        : 'It leaves your model at once, nobody sees it from then on, you included, and the system is disconnected: its sign-in is erased. Anyone you shared it with loses it too. Connect it again to use it.'}
      footer={(
        <FormActions>
          <Button variant="ghost" onClick={onClose}>Keep it</Button>
          <Button variant="danger" pending={remove.pending} onClick={() => void remove.run({ params: { sourceId: source.id } }).then((r) => {
            if (!r.ok) return;
            say(source.kind === 'file' ? `${source.name} is out of your model, and its rows and files are being deleted` : `${source.name} is out of your model, and the system is disconnected`);
            onClose();
          })}>Remove it</Button>
        </FormActions>
      )}>
      {remove.error !== undefined ? <ErrorMessage error={remove.error} /> : null}
    </Dialog>
  );
}

/** A system they connected, made theirs alone: where its kind is allowed and it feeds nothing of the organisation's. */
function MakeSystemMineDialog({ onClose }: { onClose: () => void }) {
  const say = useToast();
  const ownable = useQuery('listMyOwnableConnections', {});
  const make = useMutation('makeConnectionMine', { invalidates: ['listMySources', 'readVocabulary', 'listMyOwnableConnections'] });
  const [chosen, setChosen] = useState('');
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<string | undefined>();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const outcome = await make.run({ body: { connectionId: chosen, name: name.trim() } });
    if (!outcome.ok) return;
    if (outcome.data.status === 'failed') setProblem(`It is yours alone now, but ${outcome.data.failure ?? 'its kinds of thing were not made'}.`);
    else {
      say(`${outcome.data.name} is yours alone: nobody else reads it, administrators included`);
      onClose();
    }
  };
  return (
    <Dialog open onClose={onClose} title="Make a system yours" busy={make.pending}
      description="A system you connected becomes yours alone: nobody else reads it, administrators included, and its records become kinds of thing you ask about. Only a kind of system your administrators allow, and only while it feeds nothing of your organisation's.">
      <QueryView query={ownable} what="Your connections" isEmpty={(d) => d.connections.length === 0}
        empty={<EmptyNote>You have connected no system yet. Connect one (Connect, then Connections), then make it yours here.</EmptyNote>}>
        {(d) => (
          <form onSubmit={(event) => void submit(event)} aria-label="Make a system yours">
            <RadioGroup label="Connection" name="own-connection" value={chosen} onChange={setChosen}
              options={d.connections.map((c) => ({ value: c.connectionId, label: `${c.name} (${c.provider})`, disabled: !c.ownable, hint: c.why ?? undefined }))} />
            <TextField label="What is one of its records?" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)}
              hint="Your name for it: Visit, Expense. Where it holds several kinds of record, each keeps its own name." />
            {problem !== undefined ? <ErrorMessage error={problem} /> : null}
            {make.error !== undefined ? <ErrorMessage error={make.error} /> : null}
            <FormActions>
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
              <Button type="submit" variant="primary" pending={make.pending} disabled={chosen === '' || name.trim() === ''}>Make it mine</Button>
            </FormActions>
          </form>
        )}
      </QueryView>
    </Dialog>
  );
}

/** Your model's section: their own data, added, replaced and removed. */
export function OwnData({ onShare }: { onShare: (element: { kind: 'source'; id: string; name: string }) => void }) {
  const sources = useQuery('listMySources', {});
  const { lookup } = useVocabulary();
  const [adding, setAdding] = useState(false);
  const [owning, setOwning] = useState(false);
  const [replacing, setReplacing] = useState<Source | undefined>();
  const [removing, setRemoving] = useState<Source | undefined>();
  return (
    <Section title="Your own data" description="Spreadsheets of yours, each a kind of thing you alone see in Ask, Explore and Home. Administrators see that each exists, its size and when it was last read, never its rows."
      actions={<><Button size="sm" variant="ghost" icon="connect" onClick={() => setOwning(true)}>Make a system yours</Button><Button size="sm" icon="plus" onClick={() => setAdding(true)}>Add a spreadsheet</Button></>}>
      <QueryView query={sources} what="Your own data" isEmpty={(d) => d.sources.length === 0}
        empty={<EmptyNote>None yet. Add a spreadsheet of your own (a budget, a list you keep) and ask about it beside your organisation's data.</EmptyNote>}>
        {(d) => (
          <DataTable label="Your own data" rows={d.sources} rowKey={(x) => x.id} columns={[
            { id: 'name', header: 'Kind of thing', primary: true, cell: (x: Source) => {
              const type = x.objectTypeIds.map((id) => lookup?.types.get(id)).find((t) => t !== undefined);
              return type === undefined ? x.name : <Link href={typeHref(type.id) as never}>{type.pluralName}</Link>;
            } },
            { id: 'file', header: 'From', cell: (x) => (x.kind === 'connection' ? 'A system of yours' : <span>{x.filename} <span className={styles.muted}>{sizeText(x.sizeBytes)}</span></span>) },
            { id: 'state', header: 'State', cell: (x) => (x.status === 'ready' ? <Badge tone="ok">Ready</Badge>
              : x.status === 'reading' ? <Badge tone="info">Reading</Badge>
                : <span><Badge tone="danger">Not read</Badge> <span className={styles.muted}>{x.failure}</span></span>) },
            { id: 'read', header: 'Last read', cell: (x) => (x.lastReadAt === null ? '—' : <Time value={x.lastReadAt} />) },
            { id: 'act', header: <span className="visually-hidden">Replace or remove</span>, align: 'end', cell: (x) => (
              <span className={styles.actions}>
                {x.status === 'ready' ? <Button size="sm" variant="ghost" onClick={() => onShare({ kind: 'source', id: x.id, name: x.name })}>Share</Button> : null}
                {x.kind === 'file' ? <Button size="sm" variant="ghost" onClick={() => setReplacing(x)}>{x.status === 'failed' ? 'Try another file' : 'Replace with a newer file'}</Button> : null}
                <Button size="sm" variant="ghost" onClick={() => setRemoving(x)}>Remove</Button>
              </span>
            ) },
          ]} />
        )}
      </QueryView>
      {adding ? <AddFileDialog onClose={() => setAdding(false)} /> : null}
      {owning ? <MakeSystemMineDialog onClose={() => setOwning(false)} /> : null}
      {replacing !== undefined ? <ReplaceFileDialog source={replacing} onClose={() => setReplacing(undefined)} /> : null}
      {removing !== undefined ? <RemoveDialog source={removing} onClose={() => setRemoving(undefined)} /> : null}
    </Section>
  );
}

/** Someone's own data as an administrator reads it: that each exists, its size and when it was last read. */
export function TheirOwnData({ sources }: { sources: Output<'readMemberModel'>['sources'] }) {
  if (sources.length === 0) return null;
  return (
    <DataTable label="Their own data" rows={sources} rowKey={(x) => x.id} columns={[
      { id: 'name', header: 'Their own data', primary: true, cell: (x) => x.name },
      { id: 'file', header: 'From', cell: (x) => (x.filename === null ? 'A system of theirs' : `${x.filename}, ${sizeText(x.sizeBytes)}`) },
      { id: 'read', header: 'Last read', cell: (x) => (x.lastReadAt === null ? '—' : <Time value={x.lastReadAt} />) },
    ]} />
  );
}
