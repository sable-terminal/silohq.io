'use client';

// What Ask made (D418), open beside the conversation: a table, a chart or a document, worked on in place, the way
// Claude opens what it makes. Its owner renames it, shows an answer another way (summary, visual or table; ranking,
// series and the rest), adds headings and paragraphs, moves and removes blocks; every edit is a new version and none
// is lost: Undo and Redo step back and forward, and any version can be shown again from its history. Every figure in
// it is an answer Silo worked out (its plan run as the reader), never typed by the AI or anyone. Kept, it becomes a
// Studio report whose answers stay live, shared and exported as any report is.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Button, IconButton, LinkButton } from '../../components/button.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { ObjectPanel } from '../explorer/object.view.tsx';
import { TextArea, TextField } from '../../components/field.component.tsx';
import { Icon, type IconName } from '../../components/icon.component.tsx';
import { Menu } from '../../components/menu.component.tsx';
import { ErrorMessage, Loading } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { isApiError } from '../../api/client.api.ts';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { Answer } from './thread.view.tsx';
import { WithReferences } from './references.view.tsx';
import {
  added, CHANGE_LABEL, KIND_LABEL, kindOf, moved, removable, removed, renamed, representedAs, shownAs, worded,
  type Artifact, type ArtifactBlock, type Edit,
} from './artifactEdit.view.ts';
import styles from './artifact.view.module.css';

const KIND_ICON: Readonly<Record<ReturnType<typeof kindOf>, IconName>> = { table: 'table', chart: 'chart', summary: 'document', document: 'document', answer: 'chart' };
export const reportHref = (id: string): string => hrefWith('/studio/reports/', { report: id });

export function ArtifactPane({ threadId, artifactId, onClose }: { threadId: string; artifactId: string; onClose: () => void }) {
  const read = useQuery('readAskArtifact', { params: { artifactId } });
  if (read.data !== undefined) return <Pane threadId={threadId} artifact={read.data} onClose={onClose} refetch={read.refetch} />;
  return (
    <aside className={styles.pane} aria-label="What Ask made">
      <div className={styles.head}>
        <span className={styles.title}>What Ask made</span>
        <IconButton label="Close" icon="close" onClick={onClose} />
      </div>
      <div className={styles.body}>
        {read.status === 'error' ? <ErrorMessage error={read.error} onRetry={read.refetch} /> : <Loading label="Opening it" />}
      </div>
    </aside>
  );
}

function Pane({ threadId, artifact: a, onClose, refetch }: { threadId: string; artifact: Artifact; onClose: () => void; refetch: () => void }) {
  const say = useToast();
  const router = useRouter();
  const thread = useQuery('readAskThread', { params: { threadId } });
  const edit = useMutation('editAskArtifact', { invalidates: ['readAskArtifact', 'listAskArtifacts'] });
  const show = useMutation('showAskArtifactVersion', { invalidates: ['readAskArtifact', 'listAskArtifacts'] });
  const keep = useMutation('keepAskArtifact', { invalidates: ['readAskArtifact', 'listAskArtifacts', 'listReports'] });
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState<{ style: 'heading' | 'paragraph'; after?: string | undefined } | undefined>();
  const [editing, setEditing] = useState<string | undefined>();
  const [askNew, setAskNew] = useState(false);
  // What the last action here did, said while the version it speaks of is the one shown (Ask may change it since).
  const [said, setStatus] = useState<{ version: number; text: string } | undefined>();
  const status = said !== undefined && said.version === a.version ? said.text : '';
  const busy = edit.pending || show.pending;
  const kind = kindOf(a);

  /** A version moved elsewhere (another tab, or Ask) is shown as it is now, nothing lost; any other failure shows under the head. */
  const failed = (error: unknown) => {
    if (isApiError(error) && error.code === 'ask.artifact_moved') {
      say('It changed in another tab or by asking: here it is as it is now. Nothing was lost.', { tone: 'danger' });
      refetch();
    }
  };
  const handled = (error: unknown) => isApiError(error) && (error.code === 'ask.artifact_moved' || error.code === 'ask.artifact_report_changed');
  const failure = [edit.error, show.error, keep.error].find((e) => e !== undefined && !handled(e));
  const save = async (e: Edit): Promise<boolean> => {
    const r = await edit.run({ params: { artifactId: a.id }, body: e });
    if (!r.ok) { failed(r.error); return false; }
    setStatus({ version: r.data.version, text: `Saved as version ${r.data.version}: ${CHANGE_LABEL[e.change].toLowerCase()}.` });
    return true;
  };
  const go = async (version: number, text: string) => {
    const r = await show.run({ params: { artifactId: a.id }, body: { version, lockVersion: a.lockVersion } });
    if (!r.ok) return failed(r.error);
    setStatus({ version, text });
  };
  const keepIt = async (asNew: boolean) => {
    const r = await keep.run({ params: { artifactId: a.id }, body: { asNew } });
    if (r.ok) {
      say(a.keptReportId !== null && !asNew ? 'The report is up to date' : 'Kept as a report', { action: { label: 'Open it', onSelect: () => router.push(reportHref(r.data.reportId) as never) } });
      return r;
    }
    if (isApiError(r.error) && r.error.code === 'ask.artifact_report_changed') setAskNew(true);
    return r;
  };
  const turns = new Map((thread.data?.turns ?? []).map((t) => [t.sequence, t]));
  const history = [...a.versions].reverse();

  return (
    <aside className={styles.pane} aria-label={`${KIND_LABEL[kind]}: ${a.title ?? 'what Ask made'}`}>
      <div className={styles.head}>
        <span className={styles.kind} title={KIND_LABEL[kind]}><Icon name={KIND_ICON[kind]} size={15} /></span>
        {renaming ? (
          <Rename title={a.title ?? ''} pending={edit.pending} onCancel={() => setRenaming(false)}
            onSave={async (title) => { if (await save(renamed(a, title))) setRenaming(false); }} />
        ) : (
          <h2 className={styles.title}>
            <button type="button" className={styles.titleButton} onClick={() => setRenaming(true)} disabled={edit.blocked !== undefined} aria-label={`${a.title ?? 'Untitled'}: rename`}>
              <span className={styles.titleText}>{a.title ?? 'Untitled'}</span>
              <Icon name="edit" size={12} />
            </button>
          </h2>
        )}
        <div className={styles.tools}>
          <IconButton label="Undo" icon="undo" size="sm" disabled={a.undo === null || busy} blocked={show.blocked}
            onClick={() => void go(a.undo!, `Undone: showing version ${a.undo}.`)} />
          <IconButton label="Redo" icon="redo" size="sm" disabled={a.redo === null || busy} blocked={show.blocked}
            onClick={() => void go(a.redo!, `Redone: showing version ${a.redo}.`)} />
          <Menu label="Versions" header={<p className={styles.menuHead}>Every version is kept. Showing one never removes another.</p>}
            items={history.map((v) => ({
              label: `Version ${v.version}`, checked: v.version === a.version,
              description: `${CHANGE_LABEL[v.change]}${v.madeBy === 'ask' ? ' by Ask' : ''}`,
              disabled: busy, onSelect: () => void go(v.version, `Showing version ${v.version}.`),
            }))}
            renderTrigger={(props) => <Button {...props} size="sm" variant="ghost" iconEnd="chevronDown">Version {a.version} of {a.lastVersion}</Button>} />
          {a.keptReportId !== null ? (
            <>
              <Button size="sm" icon="refresh" pending={keep.pending} blocked={keep.blocked} onClick={() => void keepIt(false)}>Update the report</Button>
              <LinkButton size="sm" variant="ghost" icon="document" href={reportHref(a.keptReportId)}>Open the report</LinkButton>
            </>
          ) : (
            <Button size="sm" variant="primary" icon="document" pending={keep.pending} blocked={keep.blocked} onClick={() => void keepIt(false)}>Keep as a report</Button>
          )}
          <IconButton label="Close" icon="close" size="sm" onClick={onClose} />
        </div>
      </div>
      <p className={styles.status} role="status">{status}</p>
      {failure !== undefined ? <div className={styles.failure}><ErrorMessage error={failure} /></div> : null}
      <div className={styles.body}>
        <ol className={styles.blocks}>
          {a.blocks.map((b, i) => (
            <li key={b.id} className={styles.block}>
              {b.kind === 'answer' ? (
                turns.get(b.sequence) !== undefined ? (
                  // Drawn afresh when how it is shown changes (an undo included), so what shows is always the version's.
                  <Answer key={`${b.archetype ?? ''}:${b.representation ?? ''}`} threadId={threadId} turn={turns.get(b.sequence)!} shown={{
                    archetype: b.archetype ?? undefined, representation: b.representation ?? undefined,
                    onArchetype: (next) => { if (next !== b.archetype) void save(shownAs(a, b.id, next)); },
                    onRepresentation: (next) => { if (next !== b.representation) void save(representedAs(a, b.id, next)); },
                    rowAction: (o) => <ChangeRecord object={o} />,
                  }} />
                ) : thread.status === 'error' ? <ErrorMessage error={thread.error} onRetry={thread.refetch} /> : <Loading label="Reading the answer" block={false} />
              ) : editing === b.id ? (
                <Words style={b.style} initial={b.text ?? ''} pending={edit.pending} onCancel={() => setEditing(undefined)}
                  onSave={async (text) => { if (await save(worded(a, b.id, text))) setEditing(undefined); }} />
              ) : <Text block={b} resultRefOf={(id) => {
                const referred = a.blocks.find((x) => x.id === id);
                return referred?.kind === 'answer' ? turns.get(referred.sequence)?.resultRef ?? referred.resultRef : undefined;
              }} />}
              <BlockTools block={b} first={i === 0} last={i === a.blocks.length - 1} canRemove={removable(a)} busy={busy} blocked={edit.blocked}
                onEdit={() => setEditing(b.id)} onAddAfter={(style) => setDraft({ style, after: b.id })}
                onMove={(by) => { const e = moved(a, b.id, by); if (e !== undefined) void save(e); }}
                onRemove={() => void save(removed(a, b.id))} />
              {draft?.after === b.id ? (
                <Words style={draft.style} initial="" pending={edit.pending} onCancel={() => setDraft(undefined)}
                  onSave={async (text) => { if (await save(added(a, draft.style, text, b.id).edit)) setDraft(undefined); }} />
              ) : null}
            </li>
          ))}
        </ol>
        {draft !== undefined && draft.after === undefined ? (
          <Words style={draft.style} initial="" pending={edit.pending} onCancel={() => setDraft(undefined)}
            onSave={async (text) => { if (await save(added(a, draft.style, text).edit)) setDraft(undefined); }} />
        ) : (
          <div className={styles.add}>
            <Button size="sm" variant="ghost" icon="plus" blocked={edit.blocked} disabled={busy} onClick={() => setDraft({ style: 'heading' })}>Add a heading</Button>
            <Button size="sm" variant="ghost" icon="plus" blocked={edit.blocked} disabled={busy} onClick={() => setDraft({ style: 'paragraph' })}>Add a paragraph</Button>
          </div>
        )}
        <p className={styles.note}>
          Every figure here is an answer Silo worked out from your systems, read as whoever opens it; none is typed in.
          {a.keptReportId !== null ? <> Kept as <Link href={reportHref(a.keptReportId) as never}>a report</Link>.</> : null}
        </p>
      </div>
      <ConfirmDialog open={askNew} onClose={() => setAskNew(false)} title="Keep it as a new report?" confirmLabel="Keep as a new report"
        onConfirm={() => keepIt(true)}>
        <p>The report it was kept as has been changed in Studio since, so it is not overwritten. Keep this as a new report instead? The other stays as it is.</p>
      </ConfirmDialog>
    </aside>
  );
}

/**
 * D420: a row changed through its record's Actions, never typed into the table: the record opened with what may be done
 * to it, so a change is proposed, approved where the organisation asks, and every one can be reverted (Governance, Changes).
 */
function ChangeRecord({ object }: { object: { objectTypeId: string; id: string } }) {
  const [open, setOpen] = useState(false);
  const { lookup } = useVocabulary();
  const name = lookup?.typeName(object.objectTypeId).toLowerCase() ?? 'record';
  return (
    <>
      <Button size="sm" variant="ghost" icon="edit" onClick={() => setOpen(true)}>Change</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={`Change this ${name}`} size="lg">
        <p className={styles.muted}>A change goes through one of its Actions: proposed, approved where your organisation asks, and written to its system. Every change can be reverted from Governance, Changes.</p>
        <ObjectPanel address={{ objectTypeId: object.objectTypeId, objectId: object.id }} />
      </Dialog>
    </>
  );
}

function Text({ block, resultRefOf }: { block: Extract<ArtifactBlock, { kind: 'text' }>; resultRefOf: (blockId: string) => string | null | undefined }) {
  if (block.text === null) return <p className={styles.muted}>These words are no longer kept.</p>;
  if (block.style === 'heading') return <h3 className={styles.heading}>{block.text ? <WithReferences text={block.text} resultRefOf={resultRefOf} /> : 'Untitled heading'}</h3>;
  return <div className={styles.paragraph}>{block.text.split(/\n{2,}/).map((p, i) => <p key={i}><WithReferences text={p} resultRefOf={resultRefOf} /></p>)}</div>;
}

function BlockTools({ block, first, last, canRemove, busy, blocked, onEdit, onAddAfter, onMove, onRemove }: {
  block: ArtifactBlock; first: boolean; last: boolean; canRemove: boolean; busy: boolean; blocked: Parameters<typeof Button>[0]['blocked'];
  onEdit: () => void; onAddAfter: (style: 'heading' | 'paragraph') => void; onMove: (by: -1 | 1) => void; onRemove: () => void;
}) {
  const what = block.kind === 'answer' ? 'answer' : block.style;
  return (
    <div className={styles.blockTools} role="group" aria-label={`This ${what}`}>
      {block.kind === 'text' ? <IconButton label={`Edit this ${what}`} icon="edit" size="sm" disabled={busy} blocked={blocked} onClick={onEdit} /> : null}
      <IconButton label={`Move this ${what} up`} icon="arrowUp" size="sm" disabled={first || busy} blocked={blocked} onClick={() => onMove(-1)} />
      <IconButton label={`Move this ${what} down`} icon="arrowDown" size="sm" disabled={last || busy} blocked={blocked} onClick={() => onMove(1)} />
      <Menu label={`More for this ${what}`} items={[
        { label: 'Add a heading after it', icon: 'plus', disabled: busy, blocked, onSelect: () => onAddAfter('heading') },
        { label: 'Add a paragraph after it', icon: 'plus', disabled: busy, blocked, onSelect: () => onAddAfter('paragraph') },
        { separator: true },
        { label: `Remove this ${what}`, icon: 'trash', tone: 'danger', disabled: !canRemove || busy, blocked,
          description: canRemove ? 'Undo brings it back' : 'It is all there is', onSelect: onRemove },
      ]} renderTrigger={(props) => <IconButton {...props} label={`More for this ${what}`} icon="more" size="sm" />} />
    </div>
  );
}

function Words({ style, initial, pending, onSave, onCancel }: {
  style: 'heading' | 'paragraph'; initial: string; pending: boolean; onSave: (text: string) => Promise<void>; onCancel: () => void;
}) {
  const [text, setText] = useState(initial);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim() !== '') void onSave(style === 'heading' ? text.trim() : text);
  };
  return (
    <form className={styles.words} onSubmit={submit}>
      {style === 'heading'
        ? <TextField label="Heading" value={text} maxLength={200} autoFocus onChange={(e) => setText(e.target.value)} />
        : <TextArea label="Paragraph" value={text} maxLength={20_000} rows={4} autoFocus onChange={(e) => setText(e.target.value)}
          hint={/\{\{[a-z0-9-]+\}\}/.test(text) ? 'A block named in double braces, {{answer-3}}, is drawn as that answer\'s own sentence, worked out for whoever reads it.' : undefined} />}
      <div className={styles.wordsActions}>
        <Button size="sm" onClick={onCancel}>Cancel</Button>
        <Button size="sm" type="submit" variant="primary" pending={pending} disabled={text.trim() === ''}>Save</Button>
      </div>
    </form>
  );
}

function Rename({ title, pending, onSave, onCancel }: { title: string; pending: boolean; onSave: (title: string) => Promise<void>; onCancel: () => void }) {
  const [text, setText] = useState(title);
  return (
    <form className={styles.rename} onSubmit={(e) => { e.preventDefault(); if (text.trim() !== '') void onSave(text); }}>
      <TextField label="Name" hideLabel value={text} maxLength={200} autoFocus onChange={(e) => setText(e.target.value)} />
      <Button size="sm" onClick={onCancel}>Cancel</Button>
      <Button size="sm" type="submit" variant="primary" pending={pending} disabled={text.trim() === ''}>Rename</Button>
    </form>
  );
}
