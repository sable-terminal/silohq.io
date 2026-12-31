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
import { useData, useMutation, usePermits, useQuery } from '../../data/query.data.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { Answer } from './thread.view.tsx';
import { ASK_EXPORTS, DOCUMENT_EXPORTS, useAskExport } from './askExport.view.ts';
import { WithReferences } from './references.view.tsx';
import { Replay, replayPoints } from './replay.view.tsx';
import {
  added, appUseCase, CHANGE_LABEL, columnsChosen, KIND_LABEL, kindOf, moved, removable, removed, renamed, representedAs, shownAs, sortedBy, worded,
  type Artifact, type ArtifactBlock, type Edit,
} from './artifactEdit.view.ts';
import styles from './artifact.view.module.css';

const KIND_ICON: Readonly<Record<ReturnType<typeof kindOf>, IconName>> = { table: 'table', chart: 'chart', summary: 'document', document: 'document', answer: 'chart' };
export const reportHref = (id: string): string => hrefWith('/studio/reports/', { report: id });
const workbookHref = (id: string): string => hrefWith('/studio/workbooks/', { workbook: id });
const notebookHref = (id: string): string => hrefWith('/studio/notebooks/', { notebook: id });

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
  const exporting = useAskExport();
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState<{ style: 'heading' | 'paragraph'; after?: string | undefined } | undefined>();
  const [editing, setEditing] = useState<string | undefined>();
  // D420: kept again where it was kept, unless that was changed in Studio since: then, asked, kept anew.
  const [askNew, setAskNew] = useState<'report' | 'workbook' | 'notebook' | undefined>();
  const blockedOf = usePermits();
  const mayKeep = { report: blockedOf('createReport'), workbook: blockedOf('createWorkbook'), notebook: blockedOf('createNotebook') };
  // D421: kept an eye on (each answer re-run each morning, the person told when it changes), or built into an app by the AI engineer.
  const { api } = useData();
  const { lookup } = useVocabulary();
  const saveView = useMutation('saveWorkspaceView', { invalidates: ['listWorkspaceViews'] });
  const cron = useMutation('createCron', { invalidates: ['listCrons'] });
  const engagements = useQuery('listEngagements', blockedOf('listEngagements') === undefined ? {} : null, { staleMs: 60_000 });
  const engagement = engagements.data?.engagements.find((e) => e.status === 'active') ?? engagements.data?.engagements.find((e) => e.status === 'paused');
  const describe = useMutation('describeUseCase', { invalidates: ['listUseCases'] });
  const answersHere = a.blocks.filter((b): b is Extract<ArtifactBlock, { kind: 'answer' }> => b.kind === 'answer');
  const keepAnEye = async () => {
    let watched = 0;
    for (const [i, b] of answersHere.entries()) {
      const turn = thread.data?.turns.find((t) => t.sequence === b.sequence);
      const name = `${a.title ?? 'What Ask made'}${answersHere.length > 1 ? ` (${i + 1})` : ''}`.slice(0, 200);
      const view = await saveView.run({ body: { kind: 'result', name, manifestId: b.manifestId, ...(turn === undefined ? {} : { fromBindingId: turn.id }) } });
      if (!view.ok) return;
      const made = await cron.run({ body: {
        name: `Keep an eye on: ${name}`.slice(0, 200), subject: { savedViewId: view.data.id }, trigger: { schedule: '0 7 * * *' },
        condition: { kind: 'result', operator: 'differs_from_previous' }, actions: [{ kind: 'notify', recipients: [] }],
      } });
      if (!made.ok) return;
      watched += 1;
    }
    if (watched > 0) say(`Each morning Silo runs ${watched === 1 ? 'it' : `its ${watched} answers`} again and tells you on Home when ${watched === 1 ? 'it changes' : 'one changes'}`);
  };
  const buildApp = async () => {
    if (engagement === undefined || lookup === undefined) return;
    const plans = await Promise.all(answersHere.map((b) => api.call('readCompiledPlan', { params: { planId: b.manifestId } }).then((p) => p.plan, () => undefined)));
    const description = appUseCase(plans.filter((p): p is NonNullable<typeof p> => p !== undefined) as never, {
      type: (id) => lookup.typeName(id, true), property: (id) => lookup.propertyName(id),
    });
    const out = await describe.run({ params: { engagementId: engagement.id }, body: { description } });
    if (out.ok) {
      say('The AI engineer is on it');
      router.push(hrefWith('/studio/engineer/', { engagement: engagement.id, tab: 'usecases', useCase: out.data.id }) as never);
    }
  };
  // What the last action here did, said while the version it speaks of is the one shown (Ask may change it since).
  const [said, setStatus] = useState<{ version: number; text: string } | undefined>();
  const status = said !== undefined && said.version === a.version ? said.text : '';
  const busy = edit.pending || show.pending;
  const kind = kindOf(a);

  /** A version moved elsewhere (another tab, or Ask) is shown as it is now, nothing lost; any other failure shows under the head. */
  const failed = (error: unknown) => {
    if (isApiError(error) && error.code === 'ask.artifact_moved') {
      say('It changed elsewhere. Showing the latest. Nothing was lost.', { tone: 'danger' });
      refetch();
    }
  };
  const handled = (error: unknown) => isApiError(error) && (error.code === 'ask.artifact_moved' || error.code === 'ask.artifact_report_changed');
  const failure = [edit.error, show.error, keep.error, exporting.error, saveView.error, cron.error, describe.error].find((e) => e !== undefined && !handled(e));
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
  const keepIt = async (as: 'report' | 'workbook' | 'notebook', asNew: boolean) => {
    const r = await keep.run({ params: { artifactId: a.id }, body: { asNew, as } });
    if (r.ok) {
      const again = (as === 'report' ? a.keptReportId : as === 'workbook' ? a.keptWorkbookId : a.keptNotebookId) !== null && !asNew;
      const href = as === 'report' ? reportHref(r.data.kept.id) : as === 'workbook' ? workbookHref(r.data.kept.id) : notebookHref(r.data.kept.id);
      say(again ? `The ${as} is up to date` : `Kept as a ${as}`, { action: { label: 'Open it', onSelect: () => router.push(href as never) } });
      return r;
    }
    if (isApiError(r.error) && r.error.code === 'ask.artifact_kept_changed') setAskNew(as);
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
              <Button size="sm" icon="refresh" pending={keep.pending} blocked={mayKeep.report} onClick={() => void keepIt('report', false)}>Update the report</Button>
              <LinkButton size="sm" variant="ghost" icon="document" href={reportHref(a.keptReportId)}>Open the report</LinkButton>
            </>
          ) : (
            <Button size="sm" variant="primary" icon="document" pending={keep.pending} blocked={mayKeep.report} onClick={() => void keepIt('report', false)}>Keep as a report</Button>
          )}
          {/* ENG-861: straight into Files, as a document or a spreadsheet, as Claude exports what it made. */}
          <Menu label="Export" items={(a.answers === 1 ? ASK_EXPORTS : DOCUMENT_EXPORTS).map((x) => ({ label: x.label, icon: x.icon, disabled: exporting.pending, onSelect: () => void exporting.exportAs(a.id, x.format) }))}
            renderTrigger={(props) => <Button {...props} size="sm" variant="ghost" icon="download" pending={exporting.pending}>Export</Button>} />
          <Menu label="More ways to keep it" items={[
            a.keptWorkbookId !== null
              ? { label: 'Update the workbook', icon: 'refresh', blocked: mayKeep.workbook, disabled: keep.pending, onSelect: () => void keepIt('workbook', false) }
              : { label: 'Keep as a workbook', icon: 'table', description: 'Its answers as live ranges, to calculate over', blocked: mayKeep.workbook, disabled: keep.pending, onSelect: () => void keepIt('workbook', false) },
            ...(a.keptWorkbookId !== null ? [{ label: 'Open the workbook', icon: 'table' as const, href: workbookHref(a.keptWorkbookId) }] : []),
            a.keptNotebookId !== null
              ? { label: 'Update the notebook', icon: 'refresh' as const, blocked: mayKeep.notebook, disabled: keep.pending, onSelect: () => void keepIt('notebook', false) }
              : { label: 'Keep as a notebook', icon: 'document' as const, description: 'Its answers as tables, to work on in steps', blocked: mayKeep.notebook, disabled: keep.pending, onSelect: () => void keepIt('notebook', false) },
            ...(a.keptNotebookId !== null ? [{ label: 'Open the notebook', icon: 'document' as const, href: notebookHref(a.keptNotebookId) }] : []),
            { separator: true as const },
            { label: 'Keep an eye on it', icon: 'eye' as const, description: 'Silo checks it each morning and tells you if it changes',
              blocked: blockedOf('createCron') ?? blockedOf('saveWorkspaceView'), disabled: saveView.pending || cron.pending || answersHere.length === 0, onSelect: () => void keepAnEye() },
            { label: 'Build an app from it', icon: 'sparkle' as const, description: 'The AI engineer proposes an app for it',
              blocked: describe.blocked ?? (engagements.data === undefined ? (engagements.error !== undefined || blockedOf('listEngagements') !== undefined ? 'You don\'t have access to the AI engineer' : 'Reading the AI engineer')
                : engagement === undefined ? 'Start the AI engineer first, in Apps and tools' : undefined),
              disabled: describe.pending || answersHere.length === 0, onSelect: () => void buildApp() },
          ]} renderTrigger={(props) => <IconButton {...props} label="More ways to keep it" icon="more" size="sm" />} />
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
                    table: {
                      columns: b.columns, sort: b.sort,
                      onColumns: (columns) => void save(columnsChosen(a, b.id, columns)),
                      onSort: (sort) => void save(sortedBy(a, b.id, sort)),
                    },
                  }} />
                ) : thread.status === 'error' ? <ErrorMessage error={thread.error} onRetry={thread.refetch} /> : <Loading label="Reading the answer" block={false} />
              ) : null}
              {b.kind === 'answer' ? (
                <ReplayButton artifactId={a.id} blockId={b.id} resultRef={turns.get(b.sequence)?.resultRef ?? b.resultRef} title={a.title ?? 'What Ask made'} />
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
          {a.keptWorkbookId !== null ? <> Kept as <Link href={workbookHref(a.keptWorkbookId) as never}>a workbook</Link>.</> : null}
          {a.keptNotebookId !== null ? <> Kept as <Link href={notebookHref(a.keptNotebookId) as never}>a notebook</Link>.</> : null}
        </p>
      </div>
      <ConfirmDialog open={askNew !== undefined} onClose={() => setAskNew(undefined)} title={`Keep it as a new ${askNew ?? 'report'}?`} confirmLabel={`Keep as a new ${askNew ?? 'report'}`}
        onConfirm={() => keepIt(askNew ?? 'report', true)}>
        <p>The {askNew ?? 'report'} it was kept as has been changed in Apps and tools since, so it is not overwritten. Keep this as a new {askNew ?? 'report'} instead? The other stays as it is.</p>
      </ConfirmDialog>
    </aside>
  );
}

/** D422: an answer over time played as a picture drawing itself, and made into a video, where the answer is one. */
function ReplayButton({ artifactId, blockId, resultRef, title }: { artifactId: string; blockId: string; resultRef: string | null; title: string }) {
  const result = useQuery('readResult', resultRef === null ? null : { params: { queryId: resultRef } }, { staleMs: 10 * 60_000 });
  const [open, setOpen] = useState(false);
  const say = useToast();
  const router = useRouter();
  // The markings of what the answer reads, printed on every frame: a kept video carries them, as every export does.
  const markings = useMutation('readAskReplayMarkings', { refresh: false });
  const keepVideo = useMutation('keepAskReplay', { invalidates: ['listFiles'] });
  const keepBlocked = usePermits()('keepAskReplay');
  if (resultRef === null || result.data === undefined || replayPoints(result.data) === undefined) return null;
  const opened = async () => {
    setOpen(true);
    if (markings.data === undefined) await markings.run({ params: { artifactId }, body: { blockId } });
  };
  return (
    <>
      <div className={styles.add}><Button size="sm" variant="ghost" icon="play" onClick={() => void opened()}>Play it over time</Button></div>
      {open ? (
        <Replay resultRef={resultRef} title={title} onClose={() => setOpen(false)} markings={markings.data?.markings}
          problem={markings.error ?? keepVideo.error}
          onKeep={keepBlocked !== undefined || markings.data === undefined ? undefined : async (video) => {
            const content = await base64Of(video);
            const r = await keepVideo.run({ params: { artifactId }, body: { blockId, content, printedMarkingIds: markings.data!.markings.map((m) => m.id) } });
            if (r.ok) say('Kept in Files', { action: { label: 'Open it', onSelect: () => router.push(hrefWith('/files/all/', { file: r.data.file.id }) as never) } });
            return r.ok;
          }} />
      ) : null}
    </>
  );
}

/** A file's bytes as base64, for a request body. */
function base64Of(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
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
        <p className={styles.muted}>Changes go through Actions and can be undone from Governance.</p>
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
