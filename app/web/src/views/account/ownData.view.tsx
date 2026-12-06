'use client';

// Their own data (their own model, stage 5; docs/siloPersonalModel.doc.md): a spreadsheet or document of theirs becomes a
// kind of thing they alone see, in Ask, Explore and Home (a document read by Silo's AI, in the background, where they say
// it may). Kept in a Silo of theirs under a marking only they hold: administrators
// see that it exists, its size and when it was last read, never its rows. A newer file replaces its rows; removed, it is
// seen by nobody at once and deleted: a spreadsheet's rows and files purged, a system of theirs disconnected.

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { Checkbox, FileField, FormActions, RadioGroup, TextField } from '../../components/field.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useData, useMutation, useQuery } from '../../data/query.data.ts';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { typeHref } from '../../navigation/links.navigation.ts';
import { base64Of, ONE_REQUEST } from '../files/transfer.view.ts';
import styles from './account.view.module.css';

type Source = Output<'listMySources'>['sources'][number];
const ACCEPT = '.csv,.tsv,.xlsx,.xls,.pdf,.docx,.txt,.png,.jpg,.jpeg';
const SPREADSHEET = /\.(csv|tsv|xlsx|xls)$/i;
const DOCUMENT = /\.(pdf|docx|txt|png|jpe?g)$/i;

export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** The file chosen, checked before it is sent: a spreadsheet or a document, within one request. */
function chosenFile(input: HTMLInputElement | null): File | string {
  const file = input?.files?.[0];
  if (file === undefined) return 'Choose a spreadsheet or a document';
  if (!SPREADSHEET.test(file.name) && !DOCUMENT.test(file.name)) return 'Choose a spreadsheet (a .csv, .tsv, .xlsx or .xls file) or a document (a .pdf, .docx, .txt, .png or .jpg file)';
  if (file.size > ONE_REQUEST) return `Choose a file up to ${sizeText(ONE_REQUEST)}`;
  return file;
}

/** What Silo's AI does with a document, said before they agree (their Silo's carve-out). */
const AI_READS = 'Silo\'s AI reads it to find what it holds, through a model that keeps nothing it is sent and is never logged. It is charged to your organisation\'s tokens. Spreadsheets are never sent to a model.';

function AddFileDialog({ onClose }: { onClose: () => void }) {
  const say = useToast();
  const add = useMutation('addMyFile', { invalidates: ['listMySources', 'readVocabulary', 'readMyModel'] });
  const input = useRef<HTMLInputElement | null>(null);
  const [name, setName] = useState('');
  const [document, setDocument] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const file = chosenFile(input.current);
    if (typeof file === 'string') return setProblem(file);
    if (DOCUMENT.test(file.name) && !agreed) return setProblem('Say Silo\'s AI may read it, or choose a spreadsheet');
    setProblem(undefined);
    const outcome = await add.run({ body: { name: name.trim(), filename: file.name, contentBase64: await base64Of(file), readWithModel: DOCUMENT.test(file.name) && agreed } });
    if (!outcome.ok) return;
    if (outcome.data.status === 'failed') setProblem(`It was kept, but ${outcome.data.failure ?? 'it could not be read'}. Remove it, or replace it with a file that reads.`);
    else {
      say(outcome.data.status === 'reading'
        ? `Silo's AI is reading ${outcome.data.name}: it becomes yours to ask about once read, and you will be told`
        : `${outcome.data.name} is yours to ask about and explore, seen by you alone`);
      onClose();
    }
  };
  return (
    <Dialog open onClose={onClose} title="Add your own data" busy={add.pending}
      description="A spreadsheet or a document becomes a kind of thing you alone see: ask about it, explore it and add your own calculations to it. Kept in your organisation's store, seen by nobody else, administrators included, until you share it.">
      <form onSubmit={(event) => void submit(event)} aria-label="Add your own data">
        <TextField label="What is one row?" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)}
          hint="Your name for it, one of them: Budget line, Customer visit, Supplier invoice. Ask understands it by this name." />
        <FileField label="Spreadsheet or document" required accept={ACCEPT} inputRef={input}
          onFiles={(files) => setDocument(DOCUMENT.test(files[0]?.name ?? ''))}
          hint={`A spreadsheet (.csv, .tsv, .xlsx or .xls: its first row names the columns) or a document (.pdf, Word's .docx, .txt, or a scan as .png or .jpg), up to ${sizeText(ONE_REQUEST)}.`} />
        {document ? (
          <Checkbox label="Silo's AI may read it" hint={AI_READS} checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
        ) : null}
        {problem !== undefined ? <ErrorMessage error={problem} /> : null}
        {add.error !== undefined ? <ErrorMessage error={add.error} /> : null}
        <FormActions>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={add.pending} disabled={name.trim() === '' || (document && !agreed)}>Add it</Button>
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
      say(source.readByModel ? `${source.name}: Silo's AI reads the newer document, and its rows replace the earlier ones'` : `${source.name}: its rows are now the newer file's`);
      onClose();
    }
  };
  return (
    <Dialog open onClose={onClose} title={`A newer ${source.name.toLowerCase()} file`} busy={replace.pending}
      description={source.readByModel
        ? `Silo's AI reads it as it read the first, for the same fields, and its rows replace the ones read before. ${AI_READS}`
        : 'Its rows replace the ones read before. Keep the same columns, so your questions and calculations read as they did.'}>
      <form onSubmit={(event) => void submit(event)} aria-label="Replace with a newer file">
        <FileField label={source.readByModel ? 'Document' : 'Spreadsheet'} required accept={source.readByModel ? '.pdf,.docx,.txt,.png,.jpg,.jpeg' : '.csv,.tsv,.xlsx,.xls'} inputRef={input} />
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

/** Asks for a source of theirs to become the organisation's, after saying what that means and who decides. */
function GiveDialog({ source, onClose }: { source: Source; onClose: () => void }) {
  const say = useToast();
  const give = useMutation('giveMySource', { invalidates: ['listMySources'] });
  const [reason, setReason] = useState('');
  return (
    <Dialog open onClose={onClose} title={`Give ${source.name} to your organisation?`} size="sm" busy={give.pending}
      description={`It stops being yours alone: your marking comes off it, and it becomes your organisation's data, read by whoever may read ${source.kind === 'file' ? 'the store it is kept in' : 'the system it is in'}, and looked after by your administrators. Someone you shared it with decides, never you; until they do, it stays yours. Share it first with whoever should decide.`}
      footer={(
        <FormActions>
          <Button variant="ghost" onClick={onClose}>Keep it mine</Button>
          <Button variant="primary" pending={give.pending} onClick={() => void give.run({ params: { sourceId: source.id }, body: reason.trim() === '' ? {} : { reason: reason.trim() } }).then((r) => {
            if (!r.ok) return;
            say(`${source.name} waits for someone you shared it with to agree it becomes your organisation's`);
            onClose();
          })}>Ask to give it</Button>
        </FormActions>
      )}>
      <TextField label="Why (optional)" maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)}
        hint="What whoever decides reads: what it is for, and who will use it." />
      {give.error !== undefined ? <ErrorMessage error={give.error} /> : null}
    </Dialog>
  );
}

/** Your model's section: their own data, added, replaced and removed. */
export function OwnData({ onShare }: { onShare: (element: { kind: 'source'; id: string; name: string }) => void }) {
  // While a document is being read, its state is looked at again every few seconds; once read, its kind of thing is in the vocabulary.
  const [polling, setPolling] = useState(false);
  const sources = useQuery('listMySources', {}, polling ? { refreshMs: 3_000 } : {});
  const reading = sources.data?.sources.some((x) => x.status === 'reading') === true;
  const { cache } = useData();
  useEffect(() => {
    if (polling && !reading) cache.invalidate((n) => n === 'readVocabulary' || n === 'readMyModel');
    setPolling(reading);
  }, [reading, polling, cache]);
  const { lookup } = useVocabulary();
  const [adding, setAdding] = useState(false);
  const [owning, setOwning] = useState(false);
  const [replacing, setReplacing] = useState<Source | undefined>();
  const [removing, setRemoving] = useState<Source | undefined>();
  const [giving, setGiving] = useState<Source | undefined>();
  return (
    <Section title="Your own data" description="Spreadsheets, documents and systems of yours, each a kind of thing you alone see in Ask, Explore and Home. Administrators see that each exists, its size and when it was last read, never its rows."
      actions={<><Button size="sm" variant="ghost" icon="connect" onClick={() => setOwning(true)}>Make a system yours</Button><Button size="sm" icon="plus" onClick={() => setAdding(true)}>Add a file</Button></>}>
      <QueryView query={sources} what="Your own data" isEmpty={(d) => d.sources.length === 0}
        empty={<EmptyNote>None yet. Add a spreadsheet or a document of your own (a budget, a list you keep, invoices you were sent) and ask about it beside your organisation's data.</EmptyNote>}>
        {(d) => (
          <DataTable label="Your own data" rows={d.sources} rowKey={(x) => x.id} columns={[
            { id: 'name', header: 'Kind of thing', primary: true, cell: (x: Source) => {
              const type = x.objectTypeIds.map((id) => lookup?.types.get(id)).find((t) => t !== undefined);
              return type === undefined ? x.name : <Link href={typeHref(type.id) as never}>{type.pluralName}</Link>;
            } },
            { id: 'file', header: 'From', cell: (x) => (x.kind === 'connection' ? 'A system of yours'
              : <span>{x.filename} <span className={styles.muted}>{sizeText(x.sizeBytes)}{x.readByModel ? ', read by Silo\'s AI' : ''}</span></span>) },
            { id: 'state', header: 'State', cell: (x) => (x.status === 'given' ? <Badge tone="info">Given to your organisation</Badge>
              : x.giving === 'waiting' ? <span><Badge tone="warn">Being given</Badge> <span className={styles.muted}>Someone you shared it with decides</span></span>
                : x.status === 'ready' ? <span><Badge tone="ok">Ready</Badge>{x.giving === 'declined' ? <span className={styles.muted}> Not given: declined, or nobody decided in time</span> : null}</span>
              : x.status === 'reading' ? <Badge tone="info">{x.readByModel ? 'Silo\'s AI is reading it' : 'Reading'}</Badge>
                : <span><Badge tone="danger">Not read</Badge> <span className={styles.muted}>{x.failure}</span></span>) },
            { id: 'read', header: 'Last read', cell: (x) => (x.lastReadAt === null ? '—' : <Time value={x.lastReadAt} />) },
            { id: 'act', header: <span className="visually-hidden">Replace or remove</span>, align: 'end', cell: (x) => (
              x.status === 'given' ? <span className={styles.muted}>Your organisation's now</span> : (
                <span className={styles.actions}>
                  {x.status === 'ready' ? <Button size="sm" variant="ghost" onClick={() => onShare({ kind: 'source', id: x.id, name: x.name })}>Share</Button> : null}
                  {x.status === 'ready' && x.giving !== 'waiting' ? <Button size="sm" variant="ghost" onClick={() => setGiving(x)}>Give to your organisation</Button> : null}
                  {x.kind === 'file' ? <Button size="sm" variant="ghost" onClick={() => setReplacing(x)}>{x.status === 'failed' ? 'Try another file' : 'Replace with a newer file'}</Button> : null}
                  <Button size="sm" variant="ghost" onClick={() => setRemoving(x)}>Remove</Button>
                </span>
              )
            ) },
          ]} />
        )}
      </QueryView>
      {adding ? <AddFileDialog onClose={() => setAdding(false)} /> : null}
      {owning ? <MakeSystemMineDialog onClose={() => setOwning(false)} /> : null}
      {replacing !== undefined ? <ReplaceFileDialog source={replacing} onClose={() => setReplacing(undefined)} /> : null}
      {removing !== undefined ? <RemoveDialog source={removing} onClose={() => setRemoving(undefined)} /> : null}
      {giving !== undefined ? <GiveDialog source={giving} onClose={() => setGiving(undefined)} /> : null}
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
