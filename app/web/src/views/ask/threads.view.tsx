'use client';

// Ask (spec 36): one place (frame.view.tsx), the person's threads down a rail and the open thread beside them. A new
// question starts here, or with one of the AI agents the person may ask (D236); a thread is renamed, rescoped to
// everything, or archived from its header. ?new=1&q= starts a thread with that question (Home's box, search's "Ask:"
// entry and the + menu).

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '../../components/badge.component.tsx';
import { Button, IconButton } from '../../components/button.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField, TextField } from '../../components/field.component.tsx';
import { Icon } from '../../components/icon.component.tsx';
import { Menu } from '../../components/menu.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, usePermits, useQuery } from '../../data/query.data.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { useVocabulary, type ObjectType } from '../../hooks/vocabulary.hook.ts';
import { threadHref } from '../../navigation/links.navigation.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { Composer, queueQuestion, ThreadView } from './thread.view.tsx';
import type { Effort } from './effort.view.tsx';
import { ArtifactPane } from './artifact.view.tsx';
import { AskReadiness } from './readiness.view.tsx';
import { AskFrame } from './frame.view.tsx';
import { describedFromAsk, handedOver } from '../work/kit.view.ts';
import { composeFromAsk } from './workspace.view.ts';
import { SharedThread, ShareThread } from './shared.view.tsx';
import { appEditorHref } from '../../navigation/links.navigation.ts';
import { openBeside } from '../../shell/split.shell.tsx';
import { AskInspector } from './inspector.view.tsx';
import styles from './ask.view.module.css';
import { useAction } from '../../hooks/action.hook.ts';

type Scope = { kind: string; page?: string } | null;

/** How a thread's scope reads. */
export function scopeText(scope: Scope): string {
  if (scope === null) return 'Everything you may see';
  switch (scope.kind) {
    case 'page': return `The ${scope.page ?? 'page'} pages`;
    case 'object': return 'One object';
    case 'object_set': return 'An object set';
    case 'app': return 'An app';
    case 'scenario': return 'A scenario';
    case 'saved_view': return 'A saved answer';
    default: return 'A part of Silo';
  }
}

export function Threads() {
  const router = useRouter();
  const say = useToast();
  const [params, setParams] = useParams();
  const threadId = params.get('thread') ?? undefined;
  // D418: what Ask made, open beside the conversation (in the address, so it can be shared and reopened).
  const artifactId = threadId === undefined ? undefined : params.get('artifact') ?? undefined;
  // The inspector beside the conversation (the Ask workspace): the answer it shows, by its turn, in the address too.
  const inspectText = threadId === undefined ? null : params.get('inspect');
  const inspected = inspectText === null || !/^\d+$/.test(inspectText) ? undefined : Number(inspectText);
  const inspecting = { inspected, inspect: (sequence: number | undefined) => setParams({ inspect: sequence === undefined ? undefined : String(sequence) }) };
  // One panel beside the conversation at a time: the inspector while it is open, otherwise what Ask made.
  const beside = inspected !== undefined ? 'inspector' : artifactId !== undefined ? 'pane' : undefined;
  const blockedOf = usePermits();
  const agentsMine = useQuery('listAiAgents', blockedOf('listAiAgents') === undefined ? { query: { filter: 'mine' } } : null);
  const agentsShared = useQuery('listAiAgents', blockedOf('listAiAgents') === undefined ? { query: { filter: 'shared' } } : null);
  const agents = [...(agentsMine.data?.aiAgents ?? []), ...(agentsShared.data?.aiAgents ?? [])];
  const create = useMutation('createAskThread', { invalidates: ['listAskThreads'] });
  const opened = useQuery('readAskThread', threadId === undefined ? null : { params: { threadId } });
  const current = opened.data?.thread;
  usePageContext({ scope: { kind: 'page', page: 'ask' }, scopeLabel: 'Ask' });

  const start = async (body: { aiAgentId?: string }, question?: string, effort?: Effort) => {
    const made = await create.run({ body });
    if (!made.ok) return false;
    // The thread's own view asks it, so its work shows as it happens (D344).
    if (question !== undefined) queueQuestion(made.data.id, { question, ...(effort === undefined ? {} : { effort }), tool: 'answer' });
    router.push(threadHref(made.data.id) as never);
    return true;
  };
  const { data: vocabulary } = useVocabulary();
  // D405: questions written from the person's own data (where the most was spent, by name); by the types' names until then.
  const suggested = useQuery('readQuestionSuggestions', threadId === undefined && blockedOf('readQuestionSuggestions') === undefined ? {} : null, { staleMs: 10 * 60_000 });
  // Their own model, stage 4: questions about what they use most come first, each saying why.
  const suggestions: { text: string; why?: string | undefined }[] = suggested.data !== undefined && suggested.data.questions.length > 0
    ? suggested.data.questions : suggestionsOf(vocabulary?.objectTypes ?? []).map((text) => ({ text }));
  const firstWhy = suggestions.find((q) => q.why !== undefined)?.why;

  // ?new=1&q=: start a thread with the question once.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || params.get('new') === null) return;
    started.current = true;
    const q = params.get('q') ?? undefined;
    setParams({ new: undefined, q: undefined });
    if (q !== undefined && q.trim() !== '') void start({}, q.trim());
  }, []);

  // WS5: a thread a colleague shared, read as the person it was shared with.
  const shared = params.get('shared');
  if (shared !== null) {
    return (
      <AskFrame place="threads" threadId={undefined} beside={undefined}>
        <section className={styles.main} aria-label="Shared thread"><SharedThread threadId={shared} /></section>
      </AskFrame>
    );
  }

  return (
    <AskFrame place="threads" threadId={threadId} beside={beside}>
      <section className={styles.main} aria-label="Thread">
        {threadId === undefined ? (
          <div className={styles.hello}>
            <span className={styles.helloMark} aria-hidden="true"><Icon name="sparkle" size={26} /></span>
            <h2 className={styles.helloTitle}>What would you like to know?</h2>
            <p className={styles.helloLead}>Ask in plain words. Silo answers from the systems you are connected to, says where every figure came from, and reads only what you may see.</p>
            <Composer large onAsk={async (body) => start({}, body.question, body.effort)} pending={create.pending} blocked={create.blocked} error={create.error} />
            {suggestions.length > 0 ? (
              <div className={styles.starters}>
                <h3 className={styles.startersTitle}>Try asking</h3>
                {firstWhy !== undefined ? <p className={styles.startersWhy}>{firstWhy}.</p> : null}
                <ul className={styles.suggestions} aria-label="Try asking">
                  {suggestions.map((q) => (
                    <li key={q.text}>
                      <button type="button" className={styles.suggestion} disabled={create.pending} onClick={() => void start({}, q.text)} title={q.why}>
                        <Icon name="ask" size={14} />{q.text}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {/* D236: the AI agents the person may ask, each a thread of its own. */}
            {agents.length > 0 ? (
              <div className={styles.starters}>
                <h3 className={styles.startersTitle}>Or ask one of your AI agents</h3>
                <ul className={styles.suggestions} aria-label="Your AI agents">
                  {agents.map((a) => (
                    <li key={a.id}>
                      <button type="button" className={styles.suggestion} disabled={create.pending} onClick={() => void start({ aiAgentId: a.id })}>
                        <Icon name="agent" size={14} />{a.name}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <AskReadiness />
          </div>
        ) : (
          <>
            <ThreadHeader threadId={threadId} title={current?.title} scope={current?.scope ?? null} archived={current?.archivedAt != null}
              onArchived={() => {
                say('Thread archived');
                router.push('/ask/threads/' as never);
              }} />
            <ThreadView key={threadId} threadId={threadId} artifactId={artifactId} inspecting={inspecting}
              onOpenArtifact={(id) => setParams({ artifact: id, inspect: undefined }, { push: true })} />
          </>
        )}
      </section>
      {threadId !== undefined && beside === 'pane' && artifactId !== undefined ? (
        <ArtifactPane key={artifactId} threadId={threadId} artifactId={artifactId} onClose={() => setParams({ artifact: undefined }, { push: true })} />
      ) : null}
      {threadId !== undefined && beside === 'inspector' && inspected !== undefined ? (
        <AskInspector key={inspected} threadId={threadId} sequence={inspected} onClose={() => setParams({ inspect: undefined })} />
      ) : null}
    </AskFrame>
  );
}

/** A few questions to start from, made from the types the person may see. */
function suggestionsOf(types: readonly ObjectType[]): string[] {
  const out: string[] = [];
  for (const t of [...types].sort((a, b) => a.pluralName.localeCompare(b.pluralName))) {
    if (out.length >= 4) break;
    const by = t.properties.find((p) => p.effect === 'allow' && (p.dataType === 'enum' || p.dataType === 'string') && p.identityId !== t.titleProperty);
    out.push(by !== undefined && out.length % 2 === 1 ? `How many ${t.pluralName.toLowerCase()} are there by ${by.displayName.toLowerCase()}?` : `How many ${t.pluralName.toLowerCase()} are there?`);
  }
  return out;
}

function ThreadHeader({ threadId, title, scope, archived, onArchived }: { threadId: string; title: string | undefined; scope: Scope; archived: boolean; onArchived: () => void }) {
  const rename = useMutation('renameAskThread', { invalidates: ['listAskThreads', 'readAskThread'] });
  const say = useToast();
  const rescope = useAction('scopeAskThread', { failures: 'toast', said: 'This thread now asks about everything' });
  const archive = useMutation('archiveAskThread');
  const router = useRouter();
  const read = useQuery('readAskThread', { params: { threadId } });
  const compose = useMutation('draftApp', { invalidates: ['listApps', 'listMyBackgroundJobs'] });
  const [live, setLive] = useState(false);
  const [sharing, setSharing] = useState(false);
  const answers = (read.data?.turns ?? []).filter((t) => t.outcome === 'answer' && t.manifestId !== null);
  const questions = (read.data?.turns ?? []).flatMap((t) => (t.question === null ? [] : [t.question]));
  const [renaming, setRenaming] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [name, setName] = useState(title ?? '');
  useEffect(() => setName(title ?? ''), [title]);
  return (
    <header className={styles.threadHead}>
      <div className={styles.threadHeadText}>
        {/* D377: the name is where people look to change it: click it to rename. */}
        <h2 className={styles.threadHeading}>
          <button type="button" className={styles.titleButton} onClick={() => setRenaming(true)} disabled={rename.blocked !== undefined}
            title="Rename this thread" aria-label={`${title ?? 'Thread'}: rename`}>
            <span className={styles.titleText}>{title ?? 'Thread'}</span>
            <Icon name="edit" size={13} />
          </button>
        </h2>
        <span className={styles.muted}>Scoped to: {scopeText(scope)} {archived ? <Badge>Archived</Badge> : null}</span>
      </div>
      <Menu label="Thread actions" items={[
        { label: 'Rename', icon: 'edit', onSelect: () => setRenaming(true), blocked: rename.blocked },
        { label: 'Ask about everything', icon: 'globe', description: 'Remove the scope; widening is recorded on the thread', disabled: scope === null,
          blocked: rescope.blocked, onSelect: () => void rescope.run({ params: { threadId }, body: { scope: null } }) },
        { label: 'Compose a board from it', icon: 'studio', description: 'Silo lays out what you asked here as a live board: its figures, records, links and Actions', disabled: questions.length === 0, blocked: compose.blocked,
          onSelect: () => void compose.run({ body: { description: composeFromAsk(title ?? 'Thread', questions), effort: 'medium' } }).then((r) => {
            // WS2, closed 8 Dec 2026: the board opens beside the thread (the split screen), not in place of it.
            if (r.ok) {
              openBeside(appEditorHref(r.data.app.id));
              say('Silo is laying out the board beside this thread');
            }
          }) },
        { label: 'Share', icon: 'share', description: 'Named colleagues see your questions and each answer worked out again for them', onSelect: () => setSharing(true) },
        { label: 'Keep it live', icon: 'eye', description: 'Silo runs its answers again on a schedule and tells you on Home when one changes', disabled: answers.length === 0, onSelect: () => setLive(true) },
        { label: 'Keep as a skill', icon: 'sparkle', description: 'Silo writes a skill from what you asked here, to do it the same way each time', disabled: questions.length === 0,
          onSelect: () => {
            handedOver.description = describedFromAsk(title ?? 'Thread', questions);
            router.push('/work/skills/?new=1' as never);
          } },
        { separator: true },
        { label: 'Archive', icon: 'trash', tone: 'danger', disabled: archived, blocked: archive.blocked, onSelect: () => setArchiving(true) },
      ]} renderTrigger={(props) => <IconButton {...props} label="Thread actions" icon="more" />} />
      <Dialog open={renaming} onClose={() => setRenaming(false)} title="Rename the thread" size="sm" busy={rename.pending}>
        <form onSubmit={(e) => {
          e.preventDefault();
          void rename.run({ params: { threadId }, body: { title: name.trim() } }).then((r) => {
            if (!r.ok) return;
            setRenaming(false);
            say(`Renamed to “${r.data.title}”`);
          });
        }}>
          <TextField label="Name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          {rename.error !== undefined ? <ErrorMessage error={rename.error} /> : null}
          <FormActions>
            <Button onClick={() => setRenaming(false)}>Cancel</Button>
            <Button type="submit" variant="primary" pending={rename.pending} disabled={name.trim() === ''}>Rename</Button>
          </FormActions>
        </form>
      </Dialog>
      {rescope.error !== undefined ? <ErrorMessage error={rescope.error} /> : null}
      {compose.error !== undefined ? <ErrorMessage error={compose.error} /> : null}
      {sharing ? <ShareThread threadId={threadId} onClose={() => setSharing(false)} /> : null}
      {live ? <KeepLive title={title ?? 'Thread'} answers={answers.map((a) => ({ id: a.id, manifestId: a.manifestId! }))} onClose={() => setLive(false)} /> : null}
      <ConfirmDialog open={archiving} onClose={() => setArchiving(false)} title="Archive this thread?" confirmLabel="Archive"
        onConfirm={async () => {
          const outcome = await archive.run({ params: { threadId } });
          if (outcome.ok) onArchived();
          return outcome;
        }}>
        <p>It moves to your archived threads and takes no new question. Its turns are kept.</p>
      </ConfirmDialog>
    </header>
  );
}

const EVERY: { value: string; label: string; cron: string }[] = [
  { value: 'hourly', label: 'Every hour', cron: '0 * * * *' }, { value: 'daily', label: 'Each morning at 7', cron: '0 7 * * *' },
  { value: 'weekly', label: 'Monday mornings at 7', cron: '0 7 * * 1' },
];

/**
 * WS6 (8 Dec 2026): a workspace kept live. Each of its answers saved as a view and run again on the schedule chosen, by a
 * Cron of the person's own that tells them on Home when its result differs from the time before. Each is theirs to change
 * or stop in Crons.
 */
function KeepLive({ title, answers, onClose }: { title: string; answers: { id: string; manifestId: string }[]; onClose: () => void }) {
  const say = useToast();
  const saveView = useMutation('saveWorkspaceView', { invalidates: ['listWorkspaceViews'] });
  const cron = useMutation('createCron', { invalidates: ['listCrons'] });
  const [every, setEvery] = useState('daily');
  const [done, setDone] = useState(0);
  const run = async () => {
    const schedule = EVERY.find((e) => e.value === every)!.cron;
    let watched = 0;
    for (const [i, a] of answers.entries()) {
      const name = `${title}${answers.length > 1 ? ` (${i + 1})` : ''}`.slice(0, 200);
      const view = await saveView.run({ body: { kind: 'result', name, manifestId: a.manifestId, fromBindingId: a.id } });
      if (!view.ok) return;
      const made = await cron.run({ body: {
        name: `Live: ${name}`.slice(0, 200), subject: { savedViewId: view.data.id }, trigger: { schedule },
        condition: { kind: 'result', operator: 'differs_from_previous' }, actions: [{ kind: 'notify', recipients: [] }],
      } });
      if (!made.ok) return;
      watched += 1;
      setDone(watched);
    }
    say(`Kept live: ${watched === 1 ? 'its answer runs' : `its ${watched} answers run`} again ${EVERY.find((e) => e.value === every)!.label.toLowerCase()}, and Home tells you when one changes`);
    onClose();
  };
  return (
    <Dialog open onClose={onClose} title="Keep it live" size="sm" busy={saveView.pending || cron.pending}>
      <form onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <p>Silo runs {answers.length === 1 ? 'its answer' : `each of its ${answers.length} answers`} again, as you, and tells you on Home when one differs from the time before. Each becomes a Cron of yours, to change or stop under Crons.</p>
        <SelectField label="How often" value={every} onChange={(e) => setEvery(e.target.value)} options={EVERY.map((e) => ({ value: e.value, label: e.label }))} />
        {done > 0 && done < answers.length ? <p className="muted">{done} of {answers.length} kept live</p> : null}
        {saveView.error !== undefined ? <ErrorMessage error={saveView.error} /> : null}
        {cron.error !== undefined ? <ErrorMessage error={cron.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" icon="eye" pending={saveView.pending || cron.pending}>Keep it live</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}
