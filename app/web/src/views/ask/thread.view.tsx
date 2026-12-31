'use client';

// An Ask thread (spec 36): its turns, each with what it came to (an answer as a table read from
// its result, re-run unmetered once the result has expired; a refusal with the narrower question
// that would work; a clarification whose candidates the person chooses; a proposed change or
// Cron, a draft never executed here; a scenario started; an explanation; outside context in its
// own block, each source cited), and the question box. A question is a record value: it is never
// shown back unless the thread kept it. Compact, it is the Ask side panel's conversation.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { Input, Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button, IconButton, LinkButton } from '../../components/button.component.tsx';
import { Icon } from '../../components/icon.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { ErrorMessage, Loading } from '../../components/states.component.tsx';
import { Spinner } from '../../components/spinner.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useData, useMutation, useQuery } from '../../data/query.data.ts';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { findingHref, objectHref } from '../../navigation/links.navigation.ts';
import { ResultTable } from '../../components/result.component.tsx';
import { isLoneFigure, ResultByRef, ResultView, useResultNames, type Representation } from '../../results/result.result.tsx';
import { proseOf } from '../../results/prose.result.ts';
import { shapeOf, type Archetype } from '../../results/structure.result.ts';
import { KIND_LABEL } from './artifactEdit.view.ts';
import { showTile } from './workspaceBoard.view.tsx';
import type { TableChoice } from '../../components/result.component.tsx';
import artifactStyles from './artifact.view.module.css';
import { AskNext } from '../../results/narrative.result.tsx';
import { hrefWith } from '../../utils/href.util.ts';
import { formatNumber, humanise, plural } from '../../utils/format.util.ts';
import { OPERATION_LABEL } from '../explorer/chain.view.ts';
import { StartAnalysis } from '../explorer/start.view.tsx';
import { SelectField } from '../../components/field.component.tsx';
import { ActionForm } from '../explorer/object.view.tsx';
import { PlanWords, TurnPlanWords } from './plan.view.tsx';
import { ScenarioInThread, WhatIf } from './simulate.view.tsx';
import { HowRead, Marked } from '../files/fileText.view.tsx';
import { keepDraftNotes } from '../studio/tableDraft.view.ts';
import { KeepAsCheck } from './checks.view.tsx';
import { STATUS as CHANGE_STATUS } from '../governance/changes.view.tsx';
import styles from './ask.view.module.css';
import { EffortSlider, useEffort, type Effort } from './effort.view.tsx';
import { ComputationFailed, ComputedAnswer } from './computed.view.tsx';
import { GiveYourselfAccess } from '../connect/whoMayUse.view.tsx';

type Thread = Output<'readAskThread'>;
type Turn = Thread['turns'][number];
type AskBody = Input<'startAskTurn'>['body'];
type Waiting = NonNullable<Output<'readAskThread'>['pending']>;

const REFUSALS: Record<string, string> = {
  no_plan: 'Silo couldn\'t understand that question.',
  bound_exceeded: 'Answering it would read more than a question may.',
  capability_missing: 'A system it needs can\'t answer that.',
  unsupported: 'That kind of question is not supported yet.',
  daily_limit: 'Your organisation\'s daily question limit is reached.',
  model_unavailable: 'Silo\'s AI model could not be reached, so nothing was asked of it.',
  source_unavailable: 'A system couldn\'t be read. Ask again in a moment.',
  computation_failed: 'Silo couldn\'t work that out.',
  // ENG-783: a value the question gave that no record holds.
  no_match: 'No records match what you asked.',
};

/** Every tool Ask knows, worded: a new one cannot be left out. */
type AskTool = (typeof import('../../../../server/src/contracts/ask/thread.contract.ts'))['ASK_TOOLS'][number];
export const TOOL_LABEL: Record<AskTool, string> = {
  answer: 'Answer questions', find_objects: 'Find objects', propose_action: 'Propose changes (a person submits them)',
  propose_cron: 'Propose Crons (a person saves them)', explain_finding: 'Explain findings', explain_lineage: 'Explain lineage',
  open_clone: 'Open the canvas', start_scenario: 'Start simulations', clarify: 'Ask what you meant',
  run_pipeline: 'Offer your own pipelines to run (you press Run it)',
};

/**
 * The questions asked from this page, by the turn they made: shown above their answers in this
 * session only. Held in memory, never stored (a question is a record value: the thread keeps it
 * sealed, and it is never sent back), so after a reload a turn says only whether it was kept.
 */
const asked = new Map<string, string>();
export function rememberQuestion(turnId: string, question: string): void {
  asked.set(turnId, question);
}

/**
 * What a refused turn said to do, as its reply gave it: the thread keeps only the reason, so it is
 * held here for this session (the UI walkthrough: the advice was gone once the thread was read again).
 */
const advice = new Map<string, string>();

/** The stages an answer took and how long, kept in this session beside its question (D344). */
type Stage = Output<'readAskProgress'>['stages'][number];
const worked = new Map<string, { stages: Stage[]; ms: number }>();
/** Stages seen while a question was being answered in the background, by the id its turn takes: what it took, once answered. */
const seen = new Map<string, { stages: Stage[]; started: number }>();

/** A question for a thread just made (from Ask's start or the panel): its view asks it, so the work shows there. */
const queued = new Map<string, AskBody>();
export function queueQuestion(threadId: string, body: AskBody): void {
  queued.set(threadId, body);
}

/** Each stage as it is under way, and once done (D344): only what Ask really does, in its order. */
const STAGE_WORDS: Record<Stage['stage'], { doing: string; done: string }> = {
  context: { doing: 'Reading the thread and checking what you may see', done: 'Read the thread and checked what you may see' },
  planning: { doing: 'Turning your question into a plan', done: 'Turned your question into a plan' },
  reading: { doing: 'Reading your systems, under your access', done: 'Read your systems, under your access' },
  computing: { doing: 'Working it out, and checking the result', done: 'Worked it out, and checked the result' },
  repairing: { doing: 'Putting right what did not pass', done: 'Put right what did not pass' },
  documents: { doing: 'Looking through your documents', done: 'Looked through your documents' },
  web: { doing: 'Searching the web', done: 'Searched the web' },
  recording: { doing: 'Writing up the answer', done: 'Wrote up the answer' },
};
export const stageText = (stage: Stage['stage'], thorough: boolean, done: boolean): string =>
  stage === 'planning' && thorough ? (done ? 'Worked out the steps to answer it' : 'Working out the steps to answer it') : STAGE_WORDS[stage][done ? 'done' : 'doing'];

/** An answer's result, a page at a time; an expired result is run again, unmetered. */
type Made = Output<'listAskArtifacts'>['artifacts'][number];

/**
 * D418: where what Ask made opens. On Ask's page, beside the conversation (the open one marked); elsewhere (the Ask
 * island), on Ask's page. Absent, answers are shown in full where they are (a saved view's own thread).
 */
interface WorkPane {
  /** On Ask's page, with the pane beside: answers are cards that open there. Elsewhere, answers in full, with a link to Ask's page. */
  beside: boolean;
  open: string | undefined; made: ReadonlyMap<number, Made>; byId: ReadonlyMap<string, Made>; show: (artifactId: string) => void;
}
const PaneContext = createContext<WorkPane | undefined>(undefined);

/** The inspector beside the conversation (the Ask workspace, 3 Dec): which turn it shows, by sequence, and how to show another. */
export interface Inspecting { inspected: number | undefined; inspect: (sequence: number | undefined) => void }
const InspectContext = createContext<Inspecting | undefined>(undefined);

/** Ask this thread with a tool of the person's choosing (a "what if" on an object): absent where the thread takes no question. */
const AskWith = createContext<((body: AskBody) => void) | undefined>(undefined);

/** What a question asked this session took, stage by stage, for the inspector (never kept). */
export function workedOf(turnId: string): { stages: Stage[]; ms: number } | undefined {
  return worked.get(turnId);
}

/** Answers asked from this page and opened beside once already: opened once only, never again on their own. */
const autoOpened = new Set<string>();

/**
 * Asked here just now: what the turn made or changed opens beside at once, as Claude opens what it makes (a lone figure
 * stays in the conversation, and nothing opens on its own twice).
 */
function useAutoOpen(turn: Turn, latest: boolean, artifactId: string | undefined, hold: boolean): void {
  const pane = useContext(PaneContext);
  useEffect(() => {
    if (pane?.beside !== true || !latest || !asked.has(turn.id) || autoOpened.has(turn.id) || artifactId === undefined || hold) return;
    autoOpened.add(turn.id);
    if (pane.open !== artifactId) pane.show(artifactId);
  }, [latest, artifactId, hold]);
}

/** D419: what is open changed as asked: which, to what version, and what changed in Silo's words. */
function EditCard({ turn, latest }: { turn: Turn; latest: boolean }) {
  const pane = useContext(PaneContext);
  const made = turn.made === null ? undefined : pane?.byId.get(turn.made.artifactId);
  useAutoOpen(turn, latest, turn.made?.artifactId, false);
  const open = turn.made !== null && pane?.open === turn.made.artifactId;
  return (
    <div className={artifactStyles.card} data-open={open}>
      <div className={artifactStyles.cardHead}>
        <Icon name="edit" size={15} />
        <span className={artifactStyles.cardTitle}>Changed: {made?.title ?? 'what is open'}</span>
        {turn.made !== null ? <Badge>{`Version ${turn.made.version}`}</Badge> : null}
        {turn.made === null || pane === undefined ? null : open ? <Badge tone="accent">Open beside</Badge> : pane.beside
          ? <Button size="sm" icon="panelRight" onClick={() => pane.show(turn.made!.artifactId)}>Open</Button>
          : <LinkButton size="sm" variant="ghost" icon="panelRight" href={hrefWith('/ask/threads/', { thread: made?.threadId ?? '', artifact: turn.made.artifactId })}>Work on it in Ask</LinkButton>}
      </div>
      <p className={artifactStyles.cardLead}>{turn.reply ?? 'Changed as asked.'}</p>
      <p className={styles.muted}>Undo in it puts back what it was before.</p>
    </div>
  );
}

/** How an answer is shown in what Ask made (D418): the author's choices, each change kept as a new version. */
export interface Shown {
  archetype?: Archetype | undefined;
  representation?: Representation | undefined;
  onArchetype?: ((archetype: Archetype) => void) | undefined;
  onRepresentation?: ((representation: Representation) => void) | undefined;
  /** D420: each object row changed through its Actions. */
  rowAction?: ((object: { objectTypeId: string; id: string }) => React.ReactNode) | undefined;
  /** D420: its table's columns and sort, kept as versions. */
  table?: Pick<TableChoice, 'columns' | 'sort' | 'onColumns' | 'onSort'> | undefined;
}

/**
 * An answer whose result has expired (UI polish, 8 Dec 2026: an old thread opened blank): read again from the systems as
 * soon as it is in view, unmetered as a re-run always is, once; if that is refused or fails, said, with the button to try.
 */
/**
 * ENG-860: an expired answer is read again once, however many places show it (its brief in the conversation and its tile
 * in the workspace): the second waits for the first, and both take the new result.
 */
const readingAgain = new Map<string, Promise<string | null>>();
export function readAgainOnce(turnId: string, run: () => Promise<{ ok: true; data: { resultRef: string | null } } | { ok: false }>): Promise<string | null> {
  let reading = readingAgain.get(turnId);
  if (reading === undefined) {
    reading = run().then((r) => (r.ok ? r.data.resultRef : null));
    readingAgain.set(turnId, reading);
    // Read again later, if it expires again.
    void reading.finally(() => window.setTimeout(() => readingAgain.delete(turnId), 60_000));
  }
  return reading;
}

export function Expired({ pending, tried, onRun, refusal, error }: {
  pending: boolean; tried: boolean; onRun: () => void; refusal: string | null; error: unknown;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const started = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (el === null || started.current) return;
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting) || started.current) return;
      started.current = true;
      seen.disconnect();
      onRun();
    });
    seen.observe(el);
    return () => seen.disconnect();
  }, [onRun]);
  if (!tried || pending) {
    return <div ref={ref} className={styles.expired} role="status"><Spinner size={14} /><span>Reading this answer again from your systems…</span><span className={styles.muted}>(not charged)</span></div>;
  }
  return (
    <div ref={ref} className={styles.expired}>
      <span>This answer&rsquo;s result has expired.</span>
      <Button size="sm" pending={pending} onClick={onRun}>Run it again</Button>
      <span className={styles.muted}>(not charged)</span>
      {refusal !== null ? <p className={styles.muted}>It could not run again: {refusal.replaceAll('_', ' ')}.</p> : null}
      {error !== undefined ? <ErrorMessage error={error} /> : null}
    </div>
  );
}

/**
 * An answer in full: its result, how it was answered, and what can be done with it next. In the work pane (D418) as
 * it was; in the conversation (the Ask workspace, 3 Dec), composed in place, its next steps in one row and how it was
 * answered in the inspector.
 */
export function Answer({ threadId, turn, shown, inline = false }: { threadId: string; turn: Turn; shown?: Shown | undefined; inline?: boolean }) {
  const [resultRef, setResultRef] = useState(turn.resultRef);
  const rerun = useMutation('rerunAskTurn', { refresh: false });
  // ENG-860: beside the workspace, an answer is said in brief in the conversation; its tile shows it in full, once.
  const brief = inline;

  const [triedHere, setTriedHere] = useState(false);
  const runAgain = () => void readAgainOnce(turn.id, () => rerun.run({ params: { threadId, sequence: turn.sequence } })).then((ref) => {
    setTriedHere(true);
    if (ref !== null) setResultRef(ref);
  });
  const again = <Expired pending={rerun.pending} tried={triedHere || rerun.data !== undefined || rerun.error !== undefined} onRun={runAgain}
    refusal={rerun.data?.refusalReason ?? null} error={rerun.error} />;
  if (resultRef === null) return again;
  return (
    <div className={styles.answer}>
      <ResultByRef key={resultRef} queryId={resultRef} label={`Answer to turn ${turn.sequence}`} expired={() => again} question={asked.get(turn.id) ?? turn.question ?? undefined}
        behind={turn.manifestId !== null && turn.chain === null ? (key) => <Behind threadId={threadId} sequence={turn.sequence} groupKey={key} /> : undefined}
        archetype={shown?.archetype} representation={shown?.representation} onArchetype={shown?.onArchetype} onRepresentation={shown?.onRepresentation} rowAction={shown?.rowAction} table={shown?.table} brief={brief} />
      {turn.manifestId !== null && turn.chain !== null ? <AnsweredInSteps turn={turn} manifestId={turn.manifestId} chain={turn.chain} /> : null}
      {inline ? <AnswerNext threadId={threadId} turn={turn} /> : (
        <>
          {turn.manifestId !== null && turn.chain === null ? <HowAnswered planId={turn.manifestId} threadId={threadId} sequence={turn.sequence} /> : null}
          {turn.manifestId !== null && turn.chain === null ? <AnalyseFurther threadId={threadId} turn={turn} /> : null}
          {turn.manifestId !== null && turn.chain === null ? <KeepAsTable threadId={threadId} turn={turn} planId={turn.manifestId} /> : null}
          {turn.manifestId !== null && turn.chain === null ? <KeepAsCheck threadId={threadId} sequence={turn.sequence} /> : null}
        </>
      )}
    </div>
  );
}

/**
 * Where an answer in the conversation goes next, in one quiet row: work on it beside (versions, a report, a video),
 * inspect where it came from, analyse it further, keep it as a check (and, where values were read from text, as a table).
 */
function AnswerNext({ threadId, turn }: { threadId: string; turn: Turn }) {
  const pane = useContext(PaneContext);
  const inspect = useContext(InspectContext);
  const askWith = useContext(AskWith);
  const make = useMutation('makeAskArtifact', { invalidates: ['listAskArtifacts'] });
  const madeId = turn.made?.artifactId ?? pane?.made.get(turn.sequence)?.id;
  const workOn = async () => {
    if (pane === undefined) return;
    if (madeId !== undefined) return pane.show(madeId);
    const r = await make.run({ body: { threadId, sequence: turn.sequence } });
    if (r.ok) pane.show(r.data.id);
  };
  const open = madeId !== undefined && pane?.open === madeId;
  return (
    <>
    <div className={styles.next} role="group" aria-label="Next with this answer">
      {pane?.beside === true && turn.resultRef !== null ? (
        <Button size="sm" variant="secondary" icon="arrowRight" onClick={() => showTile(turn.sequence)}>In the workspace</Button>
      ) : null}
      {pane !== undefined ? (
        <Button size="sm" variant="ghost" aria-pressed={open} icon="panelRight" pending={make.pending} blocked={make.blocked} disabled={open} onClick={() => void workOn()}
          title="Open it beside the chat">
          {open ? 'Open beside' : 'Work on it'}
        </Button>
      ) : null}
      {inspect !== undefined ? (
        <Button size="sm" variant="ghost" icon="eye" aria-pressed={inspect.inspected === turn.sequence}
          onClick={() => inspect.inspect(inspect.inspected === turn.sequence ? undefined : turn.sequence)}>Inspect</Button>
      ) : null}
      {turn.manifestId !== null && turn.chain === null ? <AnalyseFurther threadId={threadId} turn={turn} /> : null}
      {turn.manifestId !== null && turn.chain === null ? <KeepAsCheck threadId={threadId} sequence={turn.sequence} /> : null}
      {askWith !== undefined && turn.resultRef !== null ? <WhatIf queryId={turn.resultRef} ask={askWith} /> : null}
      {make.error !== undefined ? <ErrorMessage error={make.error} /> : null}
    </div>
    {turn.manifestId !== null && turn.chain === null ? <KeepAsTable threadId={threadId} turn={turn} planId={turn.manifestId} /> : null}
    </>
  );
}

/**
 * D401, the evidence at once: the records a figure measured, right under it, each by its title opening its own page, with
 * the amounts it added; read as the asker, with the answer's own values, never charged.
 */
function Behind({ threadId, sequence, groupKey }: { threadId: string; sequence: number; groupKey: Record<string, unknown> }) {
  const read = useQuery('listAskBehind', { params: { threadId, sequence }, body: { key: groupKey as Record<string, string | number | boolean | null> } }, { staleMs: 10 * 60_000 });
  const ref = read.data?.resultRef ?? null;
  const result = useQuery('readResult', ref === null ? null : { params: { queryId: ref } }, { staleMs: 10 * 60_000 });
  if (read.status === 'error') return <ErrorMessage error={read.error} onRetry={read.refetch} />;
  if (read.data?.refusal != null) return <p className={styles.muted}>The records behind it are not listed here: {read.data.refusal.reason}.</p>;
  if (result.status === 'error') return <ErrorMessage error={result.error} onRetry={result.refetch} />;
  if (result.data === undefined) return <Loading label="Finding the records behind it" block={false} />;
  const r = result.data;
  const shown = r.page.objects.length;
  return (
    <section className={styles.behind} aria-label="The records behind it">
      <p className={styles.behindHead}>
        {r.total === 0 ? 'No records now. They\'ve changed since.'
          : r.total === 1 ? 'The record behind it' : `The ${formatNumber(r.total)} records behind it`}
        {r.total > shown ? `; the first ${formatNumber(shown)}, the largest first` : ''}
      </p>
      {r.total > 0 ? <ResultTable page={{ queryId: r.queryId, ...r.page }} columns={r.columns} label="The records behind it" /> : null}
    </section>
  );
}

/**
 * D385: an answer whose values Silo's AI read from text is read again for each question; kept as a table, they are read
 * once and stay current. Drafted as a pipeline from the answer and opened in Studio, to check and keep.
 */
function KeepAsTable({ threadId, turn, planId }: { threadId: string; turn: Turn; planId: string }) {
  const router = useRouter();
  const plan = useQuery('readCompiledPlan', { params: { planId } }, { staleMs: 30 * 60_000 });
  const draft = useMutation('draftAskTable', { refresh: false });
  const create = useMutation('createPipeline', { invalidates: ['listPipelines'] });
  if ((plan.data?.plan.extract ?? []).length === 0) return null;
  const keep = async () => {
    const d = await draft.run({ params: { threadId, sequence: turn.sequence } });
    if (!d.ok) return;
    const made = await create.run({ body: { name: d.data.name, document: d.data.document } });
    if (!made.ok) return;
    keepDraftNotes(made.data.id, { identifier: d.data.identifier, added: d.data.added, notCarried: d.data.notCarried });
    router.push(hrefWith('/studio/pipelines/', { pipeline: made.data.id }) as never);
  };
  return (
    <div className={styles.expired}>
      <span className={styles.muted}>Silo&apos;s AI read these from the records&apos; text.</span>
      <Button size="sm" icon="table" pending={draft.pending || create.pending} blocked={create.blocked} onClick={() => void keep()}>Keep as a table</Button>
      {draft.error !== undefined ? <ErrorMessage error={draft.error} /> : create.error !== undefined ? <ErrorMessage error={create.error} /> : null}
    </div>
  );
}

/**
 * A harder question answered as a chain of steps (37.8): what each step did, and the chain opened
 * in Analysis with the turn's own values, where every step's output can be seen.
 */
function AnsweredInSteps({ turn, manifestId, chain }: { turn: Turn; manifestId: string; chain: NonNullable<Turn['chain']> }) {
  const last = chain.operations.at(-1);
  return (
    <div className={styles.expired}>
      <span>Answered in {plural(chain.operations.length, 'step')}: {chain.operations.map((o) => OPERATION_LABEL[o].toLowerCase()).join(', then ')}.</span>
      {last === 'compare' ? <span className={styles.muted}>This is the first of two sets. Analysis shows both.</span> : null}
      <LinkButton size="sm" icon="chart" href={hrefWith('/explorer/analyses/', { manifest: manifestId, analysis: turn.id })}>Open in Analysis</LinkButton>
    </div>
  );
}

/** The answer continued as an analysis (37.8): its plan made steps with its values, opened in Analysis. */
function AnalyseFurther({ threadId, turn }: { threadId: string; turn: Turn }) {
  const make = useMutation('createWorkspaceAnalysisFromTurn', { refresh: false });
  return (
    <StartAnalysis label="Analyse further" variant="ghost" pending={make.pending} blocked={make.blocked} error={make.error}
      start={() => make.run({ body: { threadId, sequence: turn.sequence } }).then((r) => (r.ok ? r.data : undefined))} />
  );
}

/** How Silo answered, read when opened. */
function HowAnswered({ planId, threadId, sequence }: { planId: string; threadId: string; sequence: number }) {
  const [open, setOpen] = useState(false);
  const plan = useQuery('readCompiledPlan', open ? { params: { planId } } : null, { staleMs: 30 * 60_000 });
  return (
    <details className={styles.how} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>How Silo answered</summary>
      {plan.data !== undefined ? <TurnPlanWords plan={plan.data.plan} threadId={threadId} sequence={sequence} /> : plan.status === 'error' ? <ErrorMessage error={plan.error} /> : open ? <Loading label="Reading the plan" block={false} /> : null}
    </details>
  );
}

/**
 * D386: Silo's AI answering in words what was not a question over the data (a greeting, what it can do, what an answer
 * meant): its paragraphs as written, said plainly to come from the AI, never from the organisation's systems.
 */
function Reply({ text }: { text: string | null }) {
  if (text === null) return <p className={styles.muted}>Silo replied; the reply is not kept on the thread.</p>;
  return (
    <div className={styles.replyText}>
      {text.split(/\n{2,}/).map((para, i) => <p key={i}>{para.split('\n').map((line, j) => <span key={j}>{j > 0 ? <br /> : null}{line}</span>)}</p>)}
      <p className={styles.meta}>Silo&apos;s AI, not read from your data.</p>
    </div>
  );
}

/** ENG-827: a document Ask wrote from several questions, made at the turn that asked for it: opened beside, as anything Ask makes. */
function MadeDocument({ turn, latest }: { turn: Turn; latest: boolean }) {
  const pane = useContext(PaneContext);
  const made = turn.made === null ? undefined : pane?.byId.get(turn.made.artifactId);
  useAutoOpen(turn, latest, turn.made?.artifactId, false);
  if (turn.made === null) return null;
  const open = pane?.open === turn.made.artifactId;
  return (
    <div className={artifactStyles.card} data-open={open}>
      <div className={artifactStyles.cardHead}>
        <Icon name="files" size={15} />
        <span className={artifactStyles.cardTitle}>{made?.title ?? 'The document'}</span>
        {pane === undefined ? null : open ? <Badge tone="accent">Open beside</Badge> : pane.beside
          ? <Button size="sm" icon="panelRight" onClick={() => pane.show(turn.made!.artifactId)}>Open</Button>
          : <LinkButton size="sm" variant="ghost" icon="panelRight" href={hrefWith('/ask/threads/', { thread: made?.threadId ?? '', artifact: turn.made.artifactId })}>Work on it in Ask</LinkButton>}
      </div>
      <p className={styles.muted}>Each part is answered below.</p>
    </div>
  );
}

/** D393: one of the asker's pipelines, offered to run: it runs as them only when they press Run it. */
function RunPipeline({ pipelineId, name }: { pipelineId: string; name: string }) {
  const run = useMutation('runPipeline', { invalidates: ['listPipelineRuns'] });
  const ran = run.data;
  return (
    <div className={styles.draft}>
      <p><strong>Run the pipeline {name}</strong>, as you asked.</p>
      <p className={styles.muted}>Nothing runs until you press Run it.</p>
      <p>
        <Button variant="primary" size="sm" icon="play" pending={run.pending} blocked={run.blocked} disabled={ran !== undefined} onClick={() => void run.run({ params: { pipelineId } })}>Run it</Button>{' '}
        <Link href={hrefWith('/studio/pipelines/', ran === undefined ? { pipeline: pipelineId } : { pipeline: pipelineId, run: ran.id }) as never}>Open the pipeline</Link>
      </p>
      {ran !== undefined ? <p role="status">{ran.status === 'failed' ? `The run failed: ${ran.failure ?? 'open the pipeline to see why'}` : ran.status === 'completed' ? `Done: ${plural(ran.rows ?? 0, 'row')} written.` : 'Running: it carries on if you leave.'}</p> : null}
      {run.error !== undefined ? <ErrorMessage error={run.error} /> : null}
    </div>
  );
}

function TurnView({ threadId, turn, onChoose, busy, latest, earlierResult = null }: {
  threadId: string; turn: Turn; onChoose: (optionId: string) => void; busy: boolean; latest: boolean;
  /** WS3: the latest answer before this turn, whose records a change asked for here is proposed for. */
  earlierResult?: string | null;
}) {
  const { lookup } = useVocabulary();
  const pane = useContext(PaneContext);
  return (
    <article className={styles.turn} aria-label={`Turn ${turn.sequence}`}>
      <div className={styles.asked}>
        {asked.has(turn.id) || turn.question !== null ? <p className={styles.question}>{asked.get(turn.id) ?? turn.question}</p>
          : <p className={styles.questionSealed}><Icon name="lock" size={12} />{turn.questionRetained ? 'Question kept on the thread' : 'Question not kept'}</p>}
      </div>
      {/* ENG-859: the answer reads straight on from the question, as Claude's does: no avatar tile. */}
      <div className={styles.reply}>
        <div className={styles.replyBody}>
      {turn.outcome === 'reply' ? <Reply text={turn.reply} /> : null}
      {turn.outcome === 'reply' && turn.made !== null ? <MadeDocument turn={turn} latest={latest} /> : null}
      {turn.outcome === 'edit' ? <EditCard turn={turn} latest={latest} /> : null}
      {turn.outcome === 'answer' && turn.manifestId !== null
        ? (pane?.beside === true ? <Answer threadId={threadId} turn={turn} inline /> : (
          <>
            <Answer threadId={threadId} turn={turn} />
            {pane?.made.get(turn.sequence) !== undefined ? (
              <div className={styles.expired}>
                <LinkButton size="sm" variant="ghost" icon="panelRight" href={hrefWith('/ask/threads/', { thread: threadId, artifact: pane.made.get(turn.sequence)!.id })}>Work on it in Ask</LinkButton>
              </div>
            ) : null}
          </>
        )) : null}
      {turn.outcome === 'answer' && turn.computation !== null ? <ComputedAnswer threadId={threadId} turn={turn} /> : null}
      {turn.outcome === 'refusal' && turn.computation !== null ? <ComputationFailed turn={turn} /> : null}
      {/* ENG-859: a question Silo could not answer, said calmly as a note, not an alarm. */}
      {turn.outcome === 'refusal' && turn.computation === null ? (
        <div className={styles.refused} role="status">
          <Icon name="info" size={16} className={styles.refusedIcon} />
          <div className={styles.refusedText}>
            <p className={styles.refusedTitle}>{REFUSALS[turn.refusalReason ?? ''] ?? 'That could not be answered.'}</p>
            {(() => {
              const said = turn.narrowing ?? advice.get(turn.id) ?? null;
              if (said === null) return null;
              return <p className={styles.muted}>{turn.refusalReason === 'bound_exceeded' ? <>A narrower question would work: {said}</> : <>What to do: {said}.</>}</p>;
            })()}
            {/not been given/.test(turn.narrowing ?? advice.get(turn.id) ?? '') ? <GiveYourselfAccess /> : null}
          </div>
        </div>
      ) : null}
      {turn.outcome === 'clarification' && turn.clarificationOptions !== null ? (
        <div className={styles.clarify}>
          <p>Which did you mean?</p>
          <div className={styles.options}>
            {turn.clarificationOptions.map((o) => (
              <Button key={o.id} size="sm" disabled={busy} onClick={() => onChoose(o.id)}>{o.label}{o.source !== null ? ` (${o.source})` : ''}</Button>
            ))}
          </div>
        </div>
      ) : null}
      {turn.proposal !== null ? (
        <div className={styles.draft}>
          <p><strong>A change to {lookup?.typeName(turn.proposal.objectTypeId, true) ?? 'objects'}</strong>: {turn.proposal.operation}
            {turn.proposal.properties.length > 0 ? ` ${turn.proposal.properties.map((p) => {
              // The draft names its properties by API name (walked 8 Dec 2026: it read "a property you cannot see").
              const named = lookup?.types.get(turn.proposal!.objectTypeId)?.properties.find((x) => x.apiName === p || x.identityId === p);
              return (named?.displayName ?? humanise(p)).toLowerCase();
            }).join(', ')}` : ''}.</p>
          <p className={styles.muted}>
            {turn.proposal.genericEdit ? 'No confirmed Action fits: it would be a governed edit.' : `It fits ${turn.proposal.candidates.map((c) => c.displayName).join(' or ')}.`}{' '}
            Nothing changes until it is proposed and approved.
          </p>
          {turn.changes.length > 0 ? <KeptChanges changes={turn.changes} /> : null}
          {!turn.proposal.genericEdit && turn.proposal.candidates.length > 0 ? <ProposeHere candidates={turn.proposal.candidates} resultRef={turn.resultRef ?? earlierResult} threadId={threadId} sequence={turn.sequence} /> : null}
        </div>
      ) : null}
      {turn.cron !== null ? (
        <div className={styles.draft}>
          <p><strong>A Cron, as asked</strong>: {turn.cron.asWritten} (schedule {turn.cron.trigger.schedule}).</p>
          <p className={styles.muted}>Name it and save it in Crons; nothing runs until you do. <Link href="/governance/crons/?new=1">Open Crons</Link></p>
        </div>
      ) : null}
      {turn.pipelineRun !== null ? <RunPipeline pipelineId={turn.pipelineRun.pipelineId} name={turn.pipelineRun.name} /> : null}
      {turn.scenarioId !== null ? <ScenarioInThread scenarioId={turn.scenarioId} /> : null}
      {turn.explanation?.kind === 'navigation' ? (
        <p>
          {turn.explanation.target.kind === 'object_view'
            ? <Link href={objectHref({ objectTypeId: turn.explanation.target.objectTypeId, objectId: turn.explanation.target.objectId }) as never}>Open the object</Link>
            : <Link href={hrefWith('/clones/canvas/', { type: turn.explanation.target.objectTypeId }) as never}>Open the canvas on {lookup?.typeName(turn.explanation.target.objectTypeId, true) ?? 'these objects'}</Link>}
        </p>
      ) : null}
      {turn.explanation?.kind === 'finding' ? (
        <p>The finding explained: <Link href={findingHref(turn.explanation.finding.id) as never}>{turn.explanation.finding.detector} on {plural(turn.explanation.finding.objectIds.length, 'object')}</Link></p>
      ) : null}
      {turn.explanation?.kind === 'lineage' ? (
        <p>
          Lineage traced {turn.explanation.graph.direction}: {plural(turn.explanation.graph.nodes.length, 'node')}, {plural(turn.explanation.graph.edges.length, 'link')}
          {turn.explanation.graph.withheld > 0 ? `, ${turn.explanation.graph.withheld} you may not see` : ''}.{' '}
          <Link href={hrefWith('/governance/lineage/', { node: turn.explanation.graph.root }) as never}>Open in Lineage</Link>
        </p>
      ) : null}
      {turn.incompleteSources.length > 0 ? (
        <Banner tone="warn">{plural(turn.incompleteSources.length, 'source')} did not answer in time: the answer may be incomplete.</Banner>
      ) : null}
      {turn.documentContext !== null ? (
        <aside className={styles.documents} aria-label="From your documents">
          <p className={styles.meta}>From your documents. Not part of any figure.</p>
          {turn.documentContext.status === 'unavailable' ? <p className={styles.muted}>Your documents could not be searched just now.</p> : (
            <ul>
              {turn.documentContext.results.map((r) => (
                <li key={`${r.fileId}:${r.mediaItemId ?? ''}`}>
                  <Link href={(r.mediaSetId !== null ? hrefWith('/files/media/', { mediaSet: r.mediaSetId }) : hrefWith('/files/all/', { file: r.fileId })) as never}>{r.name}</Link>
                  {r.where.length > 0 ? <span className={styles.muted}> {r.where.join(', ')}</span> : null}
                  {r.method !== 'native' ? <> <HowRead method={r.method} /></> : null}
                  {r.passages.map((p, i) => <p key={i} className={styles.passage}><span className={styles.muted}>{p.label}:</span> <Marked text={p.text} marks={p.marks} /></p>)}
                </li>
              ))}
            </ul>
          )}
        </aside>
      ) : null}
      {/* The web only where it found something: an empty or unavailable search beside an answer from your own systems
          is noise (the UI walkthrough: "From the web … . Not your data." under "14 labels"). */}
      {turn.outsideContext !== null && turn.outsideContext.status === 'ok' && turn.outsideContext.results.length > 0 ? (
        <aside className={styles.outside} aria-label="From the web">
          <p className={styles.muted}>From the web, not your data: searched for &ldquo;{turn.outsideContext.query}&rdquo;, <Time value={turn.outsideContext.retrievedAt} />.</p>
          <ul>{turn.outsideContext.results.map((r) => <li key={r.url}><a href={r.url} rel="noreferrer noopener" target="_blank">{r.title}</a> <span className={styles.muted}>{r.snippet}</span></li>)}</ul>
        </aside>
      ) : null}
          {turn.tool !== 'answer' ? <p className={styles.meta}><Badge>{TOOL_LABEL[turn.tool] ?? turn.tool}</Badge></p> : null}
        </div>
      </div>
    </article>
  );
}

/** How a question would be read, without running it: a compile (charged), never a read of the systems. */
function Preview({ question, effort, onClose }: { question: string; effort: Effort; onClose: () => void }) {
  const compile = useMutation('compileQuestion', { refresh: false });
  const [asked, setAsked] = useState(false);
  if (!asked) {
    return (
      <div className={styles.preview}>
        <p className={styles.muted}>Shows how it would be answered, without reading your data. Costs a question.</p>
        <div className={styles.composerFoot}>
          <Button size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" variant="primary" blocked={compile.blocked} onClick={() => {
            setAsked(true);
            void compile.run({ body: { question, execute: false, effort, chains: effort === 'high' } });
          }}>Check it</Button>
        </div>
      </div>
    );
  }
  return (
    <div className={styles.preview}>
      {compile.pending ? <Loading label="Compiling" block={false} /> : null}
      {compile.error !== undefined ? <ErrorMessage error={compile.error} /> : null}
      {compile.data !== undefined ? (
        compile.data.outcome === 'plan' || compile.data.outcome === 'answer' ? <PlanWords plan={compile.data.plan} />
          : compile.data.outcome === 'analysis' ? <p>In {plural(compile.data.steps.length, 'step')}: {compile.data.steps.map((x) => OPERATION_LABEL[x.operation].toLowerCase()).join(', then ')}.</p>
          : compile.data.outcome === 'clarification' ? <p className={styles.muted}>Silo would ask what you meant: ask it, and choose.</p>
          : <p className={styles.muted}>Silo couldn&apos;t understand that question.</p>
      ) : null}
      <Button size="sm" onClick={onClose}>Close</Button>
    </div>
  );
}

/** The question box (D339, after Claude and ChatGPT): one rounded box, the question growing with
 * what is typed; Enter asks, Shift+Enter starts a new line; how hard to work on it as an effort
 * slider, as Claude's (7 Dec 2026); a round button to ask. */
export function Composer({ onAsk, pending, blocked, error, placeholder, tool, initial, context, preview = false, large = false }: {
  onAsk: (body: AskBody) => Promise<boolean>;
  /** Offer to check how the question would be read before asking it. */
  preview?: boolean;
  /** Text to start with: a question carried over from search. */
  initial?: string | undefined;
  pending: boolean;
  blocked: Parameters<typeof Button>[0]['blocked'];
  error: unknown;
  placeholder?: string | undefined;
  tool?: AskBody['tool'];
  /** What the question will be read with, as a chip in the box: the thread so far, and what is open beside it. */
  context?: ReactNode;
  /** The first question's box, larger, in the middle of an empty page. */
  large?: boolean;
}) {
  const [question, setQuestion] = useState(initial ?? '');
  const [effort, setEffort] = useEffort();
  const [checking, setChecking] = useState(false);
  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const text = question.trim();
    if (text === '' || pending) return;
    // Cleared at once, as Claude and ChatGPT do; put back if it could not be asked.
    setQuestion('');
    if (!(await onAsk({ question: text, effort, ...(tool === undefined ? {} : { tool }) }))) setQuestion(text);
  };
  return (
    <form className={[styles.composer, large ? styles.composerLarge : ''].filter(Boolean).join(' ')} onSubmit={(e) => void submit(e)}>
      <div className={styles.box}>
        <textarea aria-label="Your question" className={styles.input} rows={large ? 3 : 1} maxLength={2000} value={question}
          placeholder={placeholder ?? 'Ask about your data in plain words'} onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }} />
        <div className={styles.boxBar}>
          {context}
          <EffortSlider value={effort} onChange={setEffort} />
          <span className={styles.boxEnd}>
            {preview ? <IconButton size="sm" icon="eye" label="Check how it would be read" disabled={question.trim() === ''} onClick={() => setChecking(true)} /> : null}
            <Button type="submit" variant="primary" icon="send" className={styles.send} pending={pending} blocked={blocked} disabled={question.trim() === ''}>
              <span className="visually-hidden">Ask</span>
            </Button>
          </span>
        </div>
      </div>
      {error !== undefined ? <ErrorMessage error={error} /> : null}
      {checking ? <Preview key={`${question}:${effort}`} question={question.trim()} effort={effort} onClose={() => setChecking(false)} /> : null}
    </form>
  );
}

/** What the next question is read with, said plainly (the Ask workspace, 3 Dec): Ask reads everything the person may
 * see (a Lens does not narrow it), follows on from the thread so far, and asks about what is open beside it if the
 * person chose that. */
function AskContext({ turns, about }: { turns: number; about: string | undefined }) {
  const parts = [turns > 0 ? 'this thread' : undefined, about !== undefined ? 'what is open beside' : undefined].filter((x): x is string => x !== undefined);
  return (
    <span className={styles.context} title={`Silo reads everything you may see, nothing more. A follow-up question is read with the thread so far${about !== undefined ? `, and may change ${about}, as a new version` : ''}.`}>
      <Icon name="sparkle" size={12} />
      {parts.length === 0 ? 'Everything you may see' : <>With {parts.join(' and ')}</>}
    </span>
  );
}

/**
 * A question on its way (D344; background work, 4 Dec 2026): shown at once and after a reload, with what Ask is doing,
 * stage by stage, as its job does it. The person may leave: Silo carries on, and tells them when it is answered. One
 * that could not be answered says why, and offers to ask it again or to remove it.
 */
function Pending({ threadId, waiting }: { threadId: string; waiting: Waiting }) {
  const say = useToast();
  const job = waiting.job;
  const working = job.status === 'queued' || job.status === 'running';
  const progress = useQuery('readAskProgress', working ? { params: { progressId: waiting.id } } : null, { refreshMs: 700, staleMs: 0 });
  const retry = useMutation('retryPendingAskTurn', { invalidates: ['readAskThread', 'listAskThreads', 'listMyBackgroundJobs'] });
  const discard = useMutation('discardPendingAskTurn', { invalidates: ['readAskThread', 'listAskThreads', 'listMyBackgroundJobs'] });
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!working) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [working]);
  const stages = progress.data?.stages ?? [];
  // Kept for the inspector once it is answered: what it took, stage by stage.
  useEffect(() => {
    if (stages.length > 0) seen.set(waiting.id, { stages, started: Date.parse(waiting.createdAt) });
  }, [stages, waiting.id, waiting.createdAt]);
  const seconds = Math.max(0, Math.round((now - Date.parse(waiting.createdAt)) / 1000));
  const thorough = job.subject['effort'] === 'high' || job.subject['advanced'] === true;
  // D399: once the plan exists, it is shown in words while the systems (and any text) are read.
  const planId = progress.data?.planId;
  const plan = useQuery('readCompiledPlan', planId === undefined ? null : { params: { planId } }, { staleMs: 30 * 60_000 });
  return (
    <article className={styles.turn} aria-label={working ? 'Asking' : 'Not answered'}>
      <div className={styles.asked}><p className={styles.question}>{waiting.question ?? 'Your question'}</p></div>
      <div className={styles.reply}>
        <div className={styles.replyBody}>
          {working ? (
            <div className={styles.work} role="status" aria-live="polite">
              <p className={styles.workHead}>
                <span className={styles.dots} aria-hidden="true"><i /><i /><i /></span>{job.cancelRequested ? 'Stopping' : 'Thinking'}<span className={styles.workTime}>{seconds}s</span>
              </p>
              <ol className={styles.workSteps}>
                {stages.length === 0 ? <li className={styles.workStep} data-state="doing"><span className={styles.workMark} aria-hidden="true" />{job.status === 'queued' ? 'Waiting to start' : 'Starting'}</li> : null}
                {stages.map((st, i) => {
                  const done = i < stages.length - 1;
                  return (
                    <li key={st.stage} className={styles.workStep} data-state={done ? 'done' : 'doing'}>
                      <span className={styles.workMark} aria-hidden="true">{done ? <Icon name="check" size={11} /> : null}</span>
                      {stageText(st.stage, thorough, done)}{done ? '' : '…'}
                    </li>
                  );
                })}
              </ol>
              {plan.data !== undefined ? <div className={styles.workPlan}><p className={styles.muted}>How it is being answered</p><PlanWords plan={plan.data.plan} /></div> : null}
              <p className={styles.workLeave}>You can leave this page. You&apos;ll be told when it&apos;s answered.</p>
            </div>
          ) : (
            <div className={styles.work} role="status">
              <p className={styles.workHead}>{job.status === 'cancelled' ? 'Cancelled before it was answered' : 'Silo could not answer it'}</p>
              {job.status !== 'cancelled' ? <p className={styles.muted}>{job.failureMessage ?? 'Something went wrong while Silo worked on it.'}</p> : null}
              <div className={styles.next} role="group" aria-label="What to do with this question">
                <Button size="sm" variant="secondary" icon="refresh" pending={retry.pending} blocked={retry.blocked}
                  onClick={() => void retry.run({ params: { threadId } }).then((r) => { if (r.ok) say('Asked again: Silo is working on it'); })}>Ask again</Button>
                <Button size="sm" variant="ghost" pending={discard.pending} blocked={discard.blocked}
                  onClick={() => void discard.run({ params: { threadId } }).then((r) => { if (r.ok) say('Removed'); })}>Remove it</Button>
              </div>
              {retry.error !== undefined ? <ErrorMessage error={retry.error} /> : null}
              {discard.error !== undefined ? <ErrorMessage error={discard.error} /> : null}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

/** What an answer asked this session took: folded, as Claude shows its thinking; opened, each stage. */
function Worked({ turnId, thorough }: { turnId: string; thorough: boolean }) {
  const took = worked.get(turnId);
  if (took === undefined || took.stages.length === 0) return null;
  return (
    <details className={styles.worked}>
      <summary>Worked for {Math.max(1, Math.round(took.ms / 1000))}s · {plural(took.stages.length, 'step')}</summary>
      <ol className={styles.workSteps}>
        {took.stages.map((st) => (
          <li key={st.stage} className={styles.workStep} data-state="done">
            <span className={styles.workMark} aria-hidden="true"><Icon name="check" size={11} /></span>{stageText(st.stage, thorough, true)}
          </li>
        ))}
      </ol>
    </details>
  );
}

export function ThreadView({ threadId, compact = false, artifactId, onOpenArtifact, inspecting }: {
  threadId: string; compact?: boolean;
  /** D418: what Ask made that is open beside the conversation, and how to open another there; absent, it opens on Ask's page. */
  artifactId?: string | undefined; onOpenArtifact?: ((artifactId: string) => void) | undefined;
  /** The inspector beside the conversation, on Ask's page. */
  inspecting?: Inspecting | undefined;
}) {
  // Background work (4 Dec 2026): a question is asked without waiting, and answered by Ask's worker; while one is, the
  // thread is read again every moment or two until its turn appears.
  const [waitingNow, setWaitingNow] = useState(false);
  const thread = useQuery('readAskThread', { params: { threadId } }, waitingNow ? { refreshMs: 1_500, staleMs: 0 } : {});
  const ask = useMutation('startAskTurn', { invalidates: ['readAskThread', 'listAskThreads', 'listMyBackgroundJobs'] });
  const waiting = thread.data?.pending ?? null;
  const answering = waiting !== null && (waiting.job.status === 'queued' || waiting.job.status === 'running');
  useEffect(() => setWaitingNow(answering), [answering]);
  const router = useRouter();
  const artifacts = useQuery('listAskArtifacts', { params: { threadId } });
  const pane: WorkPane = {
    beside: onOpenArtifact !== undefined,
    open: artifactId,
    made: new Map((artifacts.data?.artifacts ?? []).map((a) => [a.madeAtSequence, a])),
    byId: new Map((artifacts.data?.artifacts ?? []).map((a) => [a.id, a])),
    show: onOpenArtifact ?? ((id) => router.push(hrefWith('/ask/threads/', { thread: threadId, artifact: id }) as never)),
  };  // D419: whether the next question is about what is open beside (on by default, for each thing opened).
  const [aboutOpen, setAboutOpen] = useState(true);
  useEffect(() => setAboutOpen(true), [artifactId]);
  const openTitle = artifactId === undefined ? undefined : pane.byId.get(artifactId)?.title ?? 'what is open';

  const agentId = thread.data?.thread.aiAgentId ?? null;
  const agent = useQuery('getAiAgent', agentId === null ? null : { params: { aiAgentId: agentId } });
  // An agent that does not answer questions is asked with the first thing it may do.
  const tool = agent.data !== undefined && !agent.data.tools.includes('answer') ? agent.data.tools[0] as AskBody['tool'] : undefined;
  const { cache } = useData();
  // A question asked as the thread was made that did not go through: back in the box, never lost.
  const [unasked, setUnasked] = useState<string | undefined>(undefined);
  const send = async (body: AskBody) => {
    // D419: with something open beside, the question is asked about it (it may change it) unless the person chose otherwise.
    const about = pane.beside && artifactId !== undefined && aboutOpen ? { artifactId } : {};
    const r = await ask.run({ params: { threadId }, body: { ...body, ...about } });
    if (r.ok) {
      // The turn takes the id the question waits with: what Ask makes for it opens beside once it is answered.
      if (body.clarification === undefined) rememberQuestion(r.data.pending.id, body.question);
      setWaitingNow(true);
    }
    return r.ok;
  };
  // Answered: what it took, for the inspector, and what it made or changed beside the conversation.
  const lastWaiting = useRef<string | undefined>(undefined);
  useEffect(() => {
    const was = lastWaiting.current;
    lastWaiting.current = waiting?.id;
    if (was === undefined || waiting?.id === was) return;
    const turn = thread.data?.turns.find((x) => x.id === was);
    const took = seen.get(was);
    if (turn !== undefined && took !== undefined) worked.set(turn.id, { stages: took.stages, ms: Date.parse(turn.createdAt) - took.started });
    cache.invalidate((name) => name === 'listAskArtifacts' || name === 'readAskArtifact' || name === 'listAskThreads');
  }, [waiting?.id, thread.data, cache]);
  // A question queued for this thread when it was made: asked here, once, so its work shows.
  useEffect(() => {
    const body = queued.get(threadId);
    if (body === undefined) return;
    queued.delete(threadId);
    void send(body).then((ok) => {
      if (!ok) setUnasked(body.question);
    });
  }, [threadId]);

  return (
    <QueryView query={thread} what="The thread">
      {(t) => (
        <div className={compact ? styles.compactThread : styles.thread}>
          {agentId !== null && agent.status === 'error' ? (
            <Banner tone="warn">This thread&rsquo;s AI agent is no longer available.</Banner>
          ) : null}
          {agent.data !== undefined ? (
            <aside className={styles.agent} aria-label="AI agent">
              <p><strong>Asking {agent.data.name}</strong>{agent.data.description !== '' ? <> · {agent.data.description}</> : null}</p>
              <p className={styles.muted}>It may: {agent.data.tools.map((x) => (TOOL_LABEL[x] ?? x).toLowerCase()).join('; ')}. It sees only what you may see.</p>
              {agent.data.brief !== '' ? <details><summary>Its brief</summary><p className={styles.brief}>{agent.data.brief}</p></details> : null}
            </aside>
          ) : null}
          {t.turns.length === 0 && waiting === null ? <p className={styles.firstHint}>Ask your first question below.</p> : null}
          <AskNext.Provider value={t.thread.archivedAt === null && !ask.pending && !answering ? (question) => void send({ question, ...(tool === undefined ? {} : { tool }) }) : undefined}>
          <AskWith.Provider value={t.thread.archivedAt === null && !ask.pending && !answering ? (body) => void send(body) : undefined}>
          <PaneContext.Provider value={pane}>
          <InspectContext.Provider value={inspecting}>
          <ol className={styles.turns}>
            {t.turns.map((turn, i) => (
              <li key={turn.id}>
                <TurnView threadId={threadId} turn={turn} busy={ask.pending || answering} latest={i === t.turns.length - 1 && waiting === null}
                  earlierResult={t.turns.slice(0, i).reverse().find((x) => x.resultRef !== null)?.resultRef ?? null}
                  onChoose={(optionId) => void send({ question: 'Use this', clarification: { sequence: turn.sequence, optionId } })} />
              </li>
            ))}
            {waiting !== null ? <li><Pending threadId={threadId} waiting={waiting} /></li> : null}
          </ol>
          </InspectContext.Provider>
          </PaneContext.Provider>
          </AskWith.Provider>
          </AskNext.Provider>
          <div className={styles.dock}>
            {pane.beside && openTitle !== undefined && t.thread.archivedAt === null ? (
              <p className={styles.about}>
                {aboutOpen ? <>Asking about <strong>{openTitle}</strong>: a question may change it, as a new version.</> : <>Asking about something new; <strong>{openTitle}</strong> stays as it is.</>}{' '}
                <button type="button" className={styles.aboutSwitch} onClick={() => setAboutOpen(!aboutOpen)}>
                  {aboutOpen ? 'Ask about something new instead' : 'Ask about it instead'}
                </button>
              </p>
            ) : null}
            {t.thread.archivedAt === null && !(agentId !== null && agent.status === 'error') ? (
              <Composer key={unasked ?? ''} initial={unasked} onAsk={send} pending={ask.pending} tool={tool} preview={!compact} error={ask.error}
                blocked={ask.blocked ?? (answering ? 'Still answering. Start a new thread meanwhile.' : undefined)}
                placeholder={t.turns.length > 0 ? 'Continue your investigation…' : undefined}
                context={<AskContext turns={t.turns.length} about={pane.beside && aboutOpen ? openTitle : undefined} />} />
            ) : t.thread.archivedAt !== null ? <p className={styles.muted}>This thread is archived: it takes no new question.</p> : null}
            {!compact ? <p className={styles.dockNote}>Every figure says where it came from.</p> : null}
          </div>
        </div>
      )}
    </QueryView>
  );
}

export type { Thread, Turn };

/**
 * WS3 (8 Dec 2026): a change asked for in Ask, proposed in place. The Action's own form over every record the answer
 * found (the whole answer on one page; more, and it says so); proposed as the person, and its outcome shown here: what it
 * would change, its approval, and once approved, what was written.
 */
/**
 * The changes proposed from this turn (WS3, kept 8 Dec 2026), each as it stands now, read as the person from Changes: so
 * the thread shows what was proposed, and whether it was approved and done, after they leave and come back.
 */
function KeptChanges({ changes }: { changes: readonly { mutationId: string; proposedAt: string }[] }) {
  return (
    <ul className={styles.keptChanges} aria-label="Changes proposed here">
      {changes.map((c) => <KeptChange key={c.mutationId} mutationId={c.mutationId} proposedAt={c.proposedAt} />)}
    </ul>
  );
}

function KeptChange({ mutationId, proposedAt }: { mutationId: string; proposedAt: string }) {
  const read = useQuery('getMutation', { params: { mutationId } }, { staleMs: 30_000, refreshMs: 60_000 });
  const m = read.data;
  const status = m === undefined ? undefined : CHANGE_STATUS[m.status];
  return (
    <li className={styles.keptChange}>
      <Icon name="check" size={14} />
      <span>
        Proposed <Time value={proposedAt} />
        {m !== undefined ? <> for {m.rowCount === 1 && m.preview?.rows[0] !== undefined ? <span className={styles.mono}>{m.preview.rows[0].entityReference}</span> : `${m.rowCount} records`}</> : null}
      </span>
      {status !== undefined ? <Badge tone={status.tone}>{status.label}</Badge> : read.status === 'error' ? <span className={styles.muted}>could not be read</span> : null}
      <Link href={hrefWith('/governance/changes/', { change: mutationId }) as never}>Open the change</Link>
    </li>
  );
}

/** One record of an answer, read for the system it is kept in and its reference there: what a change is proposed for. */
function TargetReader({ objectTypeId, objectId, onRead }: {
  objectTypeId: string; objectId: string; onRead: (id: string, ref: { connectionId: string; reference: string } | null) => void;
}) {
  const view = useQuery('readObjectView', { body: { objectTypeId, object: { objectId } } }, { staleMs: 5 * 60_000 });
  useEffect(() => {
    if (view.data === undefined && view.status !== 'error') return;
    const ref = view.data?.outcome === 'object' ? view.data.view.references[0] : undefined;
    onRead(objectId, ref === undefined ? null : { connectionId: ref.connectionId, reference: ref.reference });
  }, [view.data, view.status, objectId, onRead]);
  return null;
}

function ProposeHere({ candidates, resultRef, threadId, sequence }: { candidates: { actionTypeId: string; displayName: string }[]; resultRef: string | null; threadId: string; sequence: number }) {
  const keep = useMutation('keepAskTurnChange', { invalidates: ['readAskThread'] });
  const [chosen, setChosen] = useState(candidates.length === 1 ? candidates[0]!.actionTypeId : '');
  const type = useQuery('getActionType', chosen === '' ? null : { params: { actionTypeId: chosen } });
  const result = useQuery('readResult', resultRef === null ? null : { params: { queryId: resultRef } }, { staleMs: 10 * 60_000 });
  const [read, setRead] = useState<ReadonlyMap<string, { connectionId: string; reference: string } | null>>(new Map());
  const onRead = useCallback((id: string, ref: { connectionId: string; reference: string } | null) => {
    setRead((was) => (was.has(id) ? was : new Map(was).set(id, ref)));
  }, []);
  if (resultRef === null) return <p className={styles.muted}>Ask for the records first.</p>;
  const objects = result.data?.page.objects ?? [];
  // Each record by its system's reference: carried by the answer where it was run with them, else read from the record's
  // own page (Ask's answers carry object ids). 8 Dec 2026, walked live: without this no answer's records could be changed.
  const unread = objects.filter((o) => (o.records ?? []).length === 0 && !read.has(o.id));
  const targets = unread.length > 0 ? [] : objects.flatMap((o) => {
    const r = (o.records ?? [])[0];
    if (r !== undefined) return [{ connectionId: r.connectionId, reference: r.reference }];
    const got = read.get(o.id);
    return got === null || got === undefined ? [] : [got];
  });
  const whole = result.data !== undefined && result.data.total <= objects.length;
  const current = type.data?.current;
  return (
    <div className={styles.stack}>
      {unread.slice(0, 200).map((o) => <TargetReader key={o.id} objectTypeId={o.objectTypeId} objectId={o.id} onRead={onRead} />)}
      {candidates.length > 1 ? (
        <SelectField label="Which Action?" value={chosen} placeholder="Choose" onChange={(e) => setChosen(e.target.value)}
          options={candidates.map((c) => ({ value: c.actionTypeId, label: c.displayName }))} />
      ) : null}
      {result.data === undefined ? null : whole && unread.length > 0 ? <p className={styles.muted}>Reading where each record is kept…</p> : !whole ? <p className={styles.muted}>The answer has {result.data.total} records, more than one page: open them in Explore to propose the change for all of them.</p>
        : targets.length === 0 ? <p className={styles.muted}>These records can&apos;t be changed from here.</p>
          : current != null && type.data !== undefined ? (
            <>
              <p>For the {targets.length === 1 ? 'record' : `${targets.length} records`} the answer found.</p>
              {keep.error !== undefined ? <ErrorMessage error={keep.error} /> : null}
              <ActionForm target={targets} onProposed={(mutationId) => void keep.run({ params: { threadId, sequence }, body: { mutationId } })} action={{
                actionTypeId: type.data.id, apiName: type.data.apiName, displayName: type.data.displayName, version: type.data.version, riskClass: current.riskClass,
                physical: false, revertBehaviour: current.revertBehaviour, target: null, state: 'available', criterion: null, parameters: current.parameters,
              } as never} />
            </>
          ) : null}
    </div>
  );
}
