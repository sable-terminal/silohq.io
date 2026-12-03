'use client';

// Ask (spec 36): the person's threads down the left, searchable, and the open thread beside
// them. A new thread starts here, or with one of the AI agents the person may ask (D236); a thread
// is renamed, rescoped to everything, or archived from its header. ?new=1&q= starts a thread with
// that question (search's "Ask:" entry and the + menu).

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '../../components/badge.component.tsx';
import { Button, IconButton } from '../../components/button.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField, TextField } from '../../components/field.component.tsx';
import { Icon } from '../../components/icon.component.tsx';
import { Menu } from '../../components/menu.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { SearchInput } from '../../components/search.component.tsx';
import { EmptyState, ErrorMessage } from '../../components/states.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, usePermits, useQuery } from '../../data/query.data.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { useVocabulary, type ObjectType } from '../../hooks/vocabulary.hook.ts';
import { threadHref } from '../../navigation/links.navigation.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { Composer, queueQuestion, ThreadView } from './thread.view.tsx';
import { ArtifactPane } from './artifact.view.tsx';
import { AskReadiness } from './readiness.view.tsx';
import { ChecksDialog } from './checks.view.tsx';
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
    case 'saved_view': return 'A saved view';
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
  const [search, setSearch] = useState('');
  const [archived, setArchived] = useState(false);
  const threads = useQuery('listAskThreads', { query: { ...(search === '' ? {} : { search }), archived: archived ? 'true' : 'false' } }, { keepPrevious: true });
  const blockedOf = usePermits();
  const agentsMine = useQuery('listAiAgents', blockedOf('listAiAgents') === undefined ? { query: { filter: 'mine' } } : null);
  const agentsShared = useQuery('listAiAgents', blockedOf('listAiAgents') === undefined ? { query: { filter: 'shared' } } : null);
  const agents = [...(agentsMine.data?.aiAgents ?? []), ...(agentsShared.data?.aiAgents ?? [])];
  const create = useMutation('createAskThread');
  const askFirst = useMutation('askQuestion', { invalidates: ['listAskThreads'] });
  const current = threadId === undefined ? undefined : threads.data?.threads.find((t) => t.id === threadId);
  const [checking, setChecking] = useState(false);
  usePageContext({ scope: { kind: 'page', page: 'ask' }, scopeLabel: 'Ask' });

  const start = async (body: { aiAgentId?: string }, question?: string, advanced = false) => {
    const made = await create.run({ body });
    if (!made.ok) return false;
    // The thread's own view asks it, so its work shows as it happens (D344).
    if (question !== undefined) queueQuestion(made.data.id, { question, advanced, tool: 'answer' });
    router.push(threadHref(made.data.id) as never);
    return true;
  };
  const { data: vocabulary } = useVocabulary();
  // D405: questions written from the person's own data (where the most was spent, by name); by the types' names until then.
  const suggested = useQuery('readQuestionSuggestions', threadId === undefined && blockedOf('readQuestionSuggestions') === undefined ? {} : null, { staleMs: 10 * 60_000 });
  const suggestions = suggested.data !== undefined && suggested.data.questions.length > 0 ? suggested.data.questions.map((q) => q.text) : suggestionsOf(vocabulary?.objectTypes ?? []);
  const groups = groupByAge(threads.data?.threads ?? []);

  // ?new=1&q=: start a thread with the question once.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || params.get('new') === null) return;
    started.current = true;
    const q = params.get('q') ?? undefined;
    setParams({ new: undefined, q: undefined });
    if (q !== undefined && q.trim() !== '') void start({}, q.trim());
  }, []);

  return (
    <div className={styles.layout} data-working={artifactId !== undefined}>
      {checking ? <ChecksDialog onClose={() => setChecking(false)} /> : null}
      <nav className={styles.side} aria-label="Your threads">
        <div className={styles.sideTop}>
          <h1 className={styles.sideTitle}><Icon name="ask" size={18} />Ask</h1>
          <Button icon="plus" className={styles.newThread} pending={create.pending} blocked={create.blocked} onClick={() => void start({})}>New thread</Button>
          <Button variant="ghost" icon="check" onClick={() => setChecking(true)}>Your checks</Button>
          <SearchInput label="Search your threads" value={search} onChange={setSearch} placeholder="Search threads" />
          {agents.length > 0 ? (
            <SelectField label="Ask an AI agent" hideLabel value="" options={agents.map((a) => ({ value: a.id, label: a.name }))} placeholder="Ask an AI agent…"
              onChange={(e) => {
                if (e.target.value !== '') void start({ aiAgentId: e.target.value });
              }} />
          ) : null}
          <div className={styles.switch} role="group" aria-label="Show">
            <button type="button" className={styles.switchButton} aria-pressed={!archived} onClick={() => setArchived(false)}>Open</button>
            <button type="button" className={styles.switchButton} aria-pressed={archived} onClick={() => setArchived(true)}>Archived</button>
          </div>
        </div>
        {create.error !== undefined ? <ErrorMessage error={create.error} /> : null}
        <div className={styles.sideList}>
          <QueryView query={threads} what="Your threads" isEmpty={(d) => d.threads.length === 0}
            empty={<p className={styles.sideEmpty}>{search !== '' ? 'No thread matches.' : archived ? 'No archived threads.' : 'Your threads appear here.'}</p>}>
            {() => (
              <>
                {groups.map((g) => (
                  <div key={g.label} className={styles.group}>
                    <h2 className={styles.groupLabel}>{g.label}</h2>
                    <ul className={styles.threadList}>
                      {g.threads.map((t) => (
                        <li key={t.id}>
                          <Link href={threadHref(t.id) as never} className={styles.threadLink} aria-current={t.id === threadId ? 'page' : undefined}
                            title={`${t.opening ?? t.title} · ${t.turnCount === 1 ? '1 turn' : `${t.turnCount} turns`}${t.aiAgentId !== null ? ' · AI agent' : ''}`}>
                            <span className={styles.threadTitle}>{t.opening ?? t.title}</span>
                            {t.aiAgentId !== null ? <Icon name="agent" size={13} /> : null}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </>
            )}
          </QueryView>
        </div>
        <div className={styles.sideFoot}>
          <Link href="/ask/views/" className={styles.sideLink}><Icon name="star" size={15} />Saved views</Link>
          <Link href="/ask/dashboard/" className={styles.sideLink}><Icon name="chart" size={15} />Dashboard</Link>
        </div>
      </nav>
      <section className={styles.main} aria-label="Thread">
        {threadId === undefined ? (
          <div className={styles.hello}>
            <span className={styles.helloMark} aria-hidden="true"><Icon name="sparkle" size={26} /></span>
            <h2 className={styles.helloTitle}>What would you like to know?</h2>
            <p className={styles.helloLead}>Ask in plain words. Silo answers over the systems you are connected to, says where every figure came from, and reads only what you may see.</p>
            <Composer large onAsk={async (body) => start({}, body.question, body.advanced === true)} pending={create.pending || askFirst.pending} blocked={create.blocked} error={create.error ?? askFirst.error} />
            {suggestions.length > 0 ? (
              <ul className={styles.suggestions} aria-label="Try asking">
                {suggestions.map((q) => (
                  <li key={q}>
                    <button type="button" className={styles.suggestion} disabled={create.pending || askFirst.pending} onClick={() => void start({}, q)}>
                      <Icon name="ask" size={14} />{q}
                    </button>
                  </li>
                ))}
              </ul>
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
            <ThreadView key={threadId} threadId={threadId} artifactId={artifactId} onOpenArtifact={(id) => setParams({ artifact: id }, { push: true })} />
          </>
        )}
      </section>
      {threadId !== undefined && artifactId !== undefined ? (
        <ArtifactPane key={artifactId} threadId={threadId} artifactId={artifactId} onClose={() => setParams({ artifact: undefined }, { push: true })} />
      ) : null}
    </div>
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

type ThreadRow = { id: string; title: string; lastActivityAt: string; turnCount: number; aiAgentId: string | null };

/** Threads by how recently they were used, newest first: today, the last seven days, older. */
function groupByAge<T extends ThreadRow>(threads: readonly T[]): { label: string; threads: T[] }[] {
  const now = Date.now();
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const buckets: { label: string; test: (t: number) => boolean; threads: T[] }[] = [
    { label: 'Today', test: (t) => t >= startOfDay.getTime(), threads: [] },
    { label: 'Previous 7 days', test: (t) => t >= now - 7 * 86_400_000, threads: [] },
    { label: 'Older', test: () => true, threads: [] },
  ];
  for (const t of [...threads].sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))) {
    buckets.find((b) => b.test(Date.parse(t.lastActivityAt)))!.threads.push(t);
  }
  return buckets.filter((b) => b.threads.length > 0).map(({ label, threads: list }) => ({ label, threads: list }));
}

function ThreadHeader({ threadId, title, scope, archived, onArchived }: { threadId: string; title: string | undefined; scope: Scope; archived: boolean; onArchived: () => void }) {
  const rename = useMutation('renameAskThread', { invalidates: ['listAskThreads', 'readAskThread'] });
  const say = useToast();
  const rescope = useAction('scopeAskThread', { failures: 'toast', said: 'This thread now asks about everything' });
  const archive = useMutation('archiveAskThread');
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
