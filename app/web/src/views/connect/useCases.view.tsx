'use client';

// Use cases (D325): a person describes what they need in their own words; the AI engineer breaks it
// into building blocks, names what the data lacks, and asks the people who know the business what
// it cannot know, waiting for their answers. Asked to build, it drafts and runs each pipeline and
// checks each figure with a person before it proposes anything. Questions are answered here, and
// from Home when one is passed to someone (the notification links to it). D416: a build also makes
// an app that tracks it and the Actions that fix it; one not proposed says why (its system has not
// earned writes, say), and (ENG-610) a Cron that tells people, counted against the data now. A finding's "Fix it" starts a use case here; ENG-561: it is followed from the finding too, and
// links back to it. ENG-626: what it must do (requirements.view.tsx) is confirmed before it builds, "does it do this?"
// is asked beside the figures, and a use case held back by the release check says by what.

import Link from 'next/link';
import { useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions, RadioGroup, SelectField, TextArea, TextField } from '../../components/field.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyState, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { useRefreshWhile } from '../../hooks/refresh.hook.ts';
import { plural } from '../../utils/format.util.ts';
import { findingHref } from '../../navigation/links.navigation.ts';
import { hrefWith } from '../../utils/href.util.ts';
import styles from './connect.view.module.css';
import { useAction } from '../../hooks/action.hook.ts';
import { GateBanner, Requirements } from './requirements.view.tsx';

type UseCase = Output<'getUseCase'>;
type Question = UseCase['questions'][number];
type Status = UseCase['status'];
type Block = NonNullable<UseCase['plan']>['blocks'][number]['block'];

const STATUS: Record<Status, { label: string; tone: 'ok' | 'warn' | 'danger' | 'neutral' | 'info' }> = {
  compiling: { label: 'Reading it', tone: 'info' }, asking: { label: 'Waiting for you', tone: 'warn' }, ready: { label: 'Ready to build', tone: 'ok' },
  // ENG-627: independent assurance before and after the build.
  assuring: { label: 'Independent checks being written', tone: 'info' }, verifying: { label: 'Checking it independently', tone: 'info' },
  repairing: { label: 'Repairing what failed', tone: 'info' },
  building: { label: 'Building', tone: 'info' }, confirming: { label: 'Checking with you', tone: 'warn' }, presenting: { label: 'Release check', tone: 'info' },
  presented: { label: 'Proposed', tone: 'ok' }, blocked: { label: 'Held back', tone: 'danger' }, failed: { label: 'Stopped', tone: 'danger' },
  abandoned: { label: 'Abandoned', tone: 'neutral' },
};
const WORKING: ReadonlySet<Status> = new Set(['compiling', 'assuring', 'building', 'verifying', 'repairing', 'presenting']);

const BLOCK: Record<Block, string> = {
  pipeline: 'Pipeline', series: 'Spread over periods', window: 'Ranks and running totals', as_of_join: 'Join as of a time', traverse: 'Follow links to every level',
  what_if: 'What-if in a simulation', optimise: 'Choose a plan (optimise)', code: 'Code', version_match: 'Version matching', aggregate: 'Group and measure', join: 'Join',
  action: 'Action', cron: 'Cron', app: 'App', extract: 'Read values from text (AI)', block: 'A registered block',
};

const PIECE: Record<UseCase['pieces'][number]['kind'], string> = { pipeline: 'Pipeline', app: 'App', action: 'Action', cron: 'Cron', model: 'Organisation model' };
/** ENG-561: a decided proposal says how it was decided, instead of offering a decision. */
const DECIDED: Record<string, string> = {
  accepted: 'Accepted', accepted_edited: 'Accepted with changes', rejected: 'Rejected', superseded: 'Replaced', withdrawn: 'Withdrawn', expired: 'Expired',
};

const shown = (answer: Question['answer']): string => (answer === null ? '' : answer === true ? 'Yes' : answer === false ? 'No' : String(answer));

/** One question and its answer form, by its kind; a figure is confirmed, or corrected in words. */
export function QuestionCard({ question, description }: { question: Question; description?: string | undefined }) {
  const say = useToast();
  const people = useDirectory();
  const answer = useMutation('answerUseCaseQuestion', { invalidates: ['getUseCase', 'listUseCases', 'listMyUseCaseQuestions', 'listFindingFixes'] });
  const assign = useMutation('assignUseCaseQuestion', { invalidates: ['getUseCase', 'listMyUseCaseQuestions', 'listFindingFixes'] });
  const [text, setText] = useState('');
  const [choice, setChoice] = useState(question.options[0] ?? '');
  const [passing, setPassing] = useState(false);
  const [to, setTo] = useState('');
  const send = async (value: string | number | boolean) => {
    const r = await answer.run({ params: { questionId: question.id }, body: { answer: value } });
    if (r.ok) { setText(''); say('Answered'); }
  };
  const open = question.status === 'open';
  return (
    <li className={styles.stackTight} aria-label={question.question}>
      {description !== undefined ? <span className={styles.muted}>About: {description.length > 140 ? `${description.slice(0, 140)}…` : description}</span> : null}
      <strong>{question.question}</strong>
      <span className={styles.muted}>{question.purpose}</span>
      {!open ? (
        <span className={styles.row}><Badge tone="ok">Answered</Badge><span>{shown(question.answer)}</span>
          <span className={styles.muted}>by {people.nameOf(question.answeredBy)}{question.answeredAt !== null ? <>, <Time value={question.answeredAt} /></> : null}</span></span>
      ) : question.phase === 'figure' ? (
        <div className={styles.row}>
          <Button variant="primary" pending={answer.pending} blocked={answer.blocked} onClick={() => send(true)}>Yes, that is right</Button>
          <TextField label="No: what it should be, or how it is worked out" hideLabel placeholder="No: what it should be, or how it is worked out" value={text} onChange={(e) => setText(e.target.value)} />
          <Button disabled={text.trim() === ''} pending={answer.pending} blocked={answer.blocked} onClick={() => send(text.trim())}>Say it is wrong</Button>
        </div>
      ) : question.phase === 'acceptance' ? (
        <div className={styles.row}>
          <Button variant="primary" pending={answer.pending} blocked={answer.blocked} onClick={() => send(true)}>Yes, it does this</Button>
          <TextField label="No: what is missing or wrong" hideLabel placeholder="No: what is missing or wrong" value={text} onChange={(e) => setText(e.target.value)} />
          <Button disabled={text.trim() === ''} pending={answer.pending} blocked={answer.blocked} onClick={() => send(text.trim())}>Say it does not</Button>
        </div>
      ) : question.answerKind === 'yes_no' ? (
        <div className={styles.row}>
          <Button pending={answer.pending} blocked={answer.blocked} onClick={() => send(true)}>Yes</Button>
          <Button pending={answer.pending} blocked={answer.blocked} onClick={() => send(false)}>No</Button>
        </div>
      ) : question.answerKind === 'choice' ? (
        <form className={styles.form} onSubmit={(e) => { e.preventDefault(); void send(choice); }}>
          <RadioGroup name={`q-${question.id}`} label="Your answer" value={choice} onChange={setChoice} options={question.options.map((o) => ({ value: o, label: o }))} />
          <FormActions><Button type="submit" variant="primary" pending={answer.pending} blocked={answer.blocked}>Answer</Button></FormActions>
        </form>
      ) : (
        <form className={styles.form} onSubmit={(e) => { e.preventDefault(); void send(question.answerKind === 'number' ? Number(text) : text.trim()); }}>
          {question.answerKind === 'number'
            ? <TextField label="Your answer" type="number" value={text} onChange={(e) => setText(e.target.value)} />
            : <TextArea label="Your answer" rows={3} value={text} onChange={(e) => setText(e.target.value)} />}
          <FormActions><Button type="submit" variant="primary" disabled={text.trim() === ''} pending={answer.pending} blocked={answer.blocked}>Answer</Button></FormActions>
        </form>
      )}
      {open ? (
        <span className={styles.row}>
          <span className={styles.muted}>Asked of {people.nameOf(question.askedOf)}{question.required ? '' : ' (optional)'}</span>
          <Button size="sm" variant="ghost" blocked={assign.blocked} onClick={() => setPassing(true)}>Pass to someone who knows</Button>
        </span>
      ) : null}
      {answer.error !== undefined ? <ErrorMessage error={answer.error} /> : null}
      <Dialog open={passing} onClose={() => setPassing(false)} title="Pass this question on" size="sm" busy={assign.pending}>
        <form className={styles.form} onSubmit={async (e) => {
          e.preventDefault();
          const r = await assign.run({ params: { questionId: question.id }, body: { membershipId: to } });
          if (r.ok) { setPassing(false); say(`Passed to ${people.nameOf(to)}; they are told`); }
        }}>
          <SelectField label="To" required value={to} placeholder="Choose a person" onChange={(e) => setTo(e.target.value)}
            options={people.members.filter((m) => m.status === 'active').map((m) => ({ value: m.membershipId, label: m.displayName }))} />
          {assign.error !== undefined ? <ErrorMessage error={assign.error} /> : null}
          <FormActions><Button onClick={() => setPassing(false)}>Cancel</Button><Button type="submit" variant="primary" disabled={to === ''} pending={assign.pending}>Pass it on</Button></FormActions>
        </form>
      </Dialog>
    </li>
  );
}

function UseCaseDetail({ useCaseId, onProposals }: { useCaseId: string; onProposals: () => void }) {
  const say = useToast();
  const read = useQuery('getUseCase', { params: { useCaseId } });
  const build = useMutation('buildUseCase', { invalidates: ['getUseCase', 'listUseCases', 'listFindingFixes'] });
  const abandon = useAction('abandonUseCase', { failures: 'toast',  invalidates: ['getUseCase', 'listUseCases', 'listFindingFixes'] });
  useRefreshWhile(read.data !== undefined && WORKING.has(read.data.status), read.refetch, 4000);
  return (
    <QueryView query={read} what="The use case">
      {(u) => {
        const before = u.questions.filter((q) => q.phase === 'before_build');
        const figures = u.questions.filter((q) => q.phase === 'figure' || q.phase === 'acceptance');
        return (
          <Section title={<span className={styles.row}>The use case <Badge tone={STATUS[u.status].tone}>{STATUS[u.status].label}</Badge></span>}
            description={<>{u.description}{u.findingId !== null ? <> <Link href={findingHref(u.findingId) as never}>The finding it fixes</Link></> : null}</>}
            actions={<>
              {u.status === 'ready' || u.status === 'blocked' ? <Button variant="primary" icon="play" pending={build.pending} blocked={build.blocked} onClick={async () => {
                const r = await build.run({ params: { useCaseId } });
                if (r.ok) say('Building: independent checks are written first, then each piece is drafted, tried, tested and checked with you');
              }}>{u.status === 'blocked' ? 'Build it again' : 'Build it'}</Button> : null}
              {u.status !== 'presented' && u.status !== 'abandoned' ? <Button variant="ghost" pending={abandon.pending} blocked={abandon.blocked} onClick={async () => {
                const r = await abandon.run({ params: { useCaseId } });
                if (r.ok) say('Abandoned');
              }}>Abandon</Button> : null}
            </>}>
            {u.failure !== null ? <Banner tone="danger" title="It stopped">{u.failure}</Banner> : null}
            <GateBanner u={u} />
            {build.error !== undefined ? <ErrorMessage error={build.error} /> : null}
            {u.plan !== null ? (
              <div className={styles.stackTight}>
                <h3 className={styles.subheading}>How it would be built</h3>
                <p>{u.plan.summary}</p>
                <ul className={styles.plainList}>{u.plan.blocks.map((b, i) => (
                  <li key={i}><strong>{BLOCK[b.block]}</strong>: {b.purpose}{b.uses.length > 0 ? <> <span className={styles.mono}>{b.uses.join(', ')}</span></> : null}</li>
                ))}</ul>
                {u.plan.gaps.length > 0 ? (
                  <Banner tone="warn" title="What the data does not hold">
                    <ul className={styles.plainList}>{u.plan.gaps.map((g, i) => <li key={i}><strong>{g.what}</strong>: {g.why}</li>)}</ul>
                  </Banner>
                ) : null}
              </div>
            ) : u.status === 'compiling' ? <p className={styles.muted}>The AI engineer is reading it against your ontology.</p> : null}
            <Requirements u={u} />
            {before.length > 0 ? (
              <div className={styles.stackTight}>
                <h3 className={styles.subheading}>Questions before it builds</h3>
                <ol className={styles.plainList}>{before.map((q) => <QuestionCard key={q.id} question={q} />)}</ol>
              </div>
            ) : null}
            {u.pieces.length > 0 ? (
              <DataTable label="What it built" rows={u.pieces} rowKey={(p) => p.name} columns={[
                { id: 'name', header: 'Built', primary: true, cell: (p) => <span className={styles.row}><Badge tone="neutral">{PIECE[p.kind]}</Badge>{p.name}</span> },
                { id: 'purpose', header: 'For', cell: (p) => <span className={styles.muted}>{p.summary ?? p.purpose}</span> },
                { id: 'state', header: 'Checked', width: 'md', cell: (p) => (p.status !== 'verified' ? <Badge tone="danger">{p.kind === 'pipeline' ? 'Failed' : 'Not proposed'}</Badge>
                  : p.kind === 'pipeline' ? <Badge tone="ok">Ran: {plural(p.rows ?? 0, 'row')}</Badge>
                    : p.kind === 'cron' ? <Badge tone="ok">Matches now: {plural(p.rows ?? 0, 'record')}</Badge> : <Badge tone="ok">{p.kind === 'app' ? 'Previewed' : 'Checked'}</Badge>) },
                { id: 'why', header: 'Why not', cell: (p) => <span className={styles.muted}>{p.failure ?? ''}</span> },
                { id: 'proposal', header: 'Proposal', width: 'sm', cell: (p) => (p.proposalId === null ? ''
                  : p.proposalStatus === 'pending' || p.proposalStatus === 'deferred' ? <Button size="sm" variant="ghost" onClick={onProposals}>Decide it</Button>
                    : <span className={styles.muted}>{DECIDED[p.proposalStatus ?? ''] ?? ''}</span>) },
              ]} />
            ) : null}
            {figures.length > 0 ? (
              <div className={styles.stackTight}>
                <h3 className={styles.subheading}>Checks before anything is proposed</h3>
                <ol className={styles.plainList}>{figures.map((q) => <QuestionCard key={q.id} question={q} />)}</ol>
              </div>
            ) : null}
          </Section>
        );
      }}
    </QueryView>
  );
}

export function UseCases({ engagementId, onProposals }: { engagementId: string; onProposals: () => void }) {
  const say = useToast();
  const [params, set] = useParams();
  const list = useQuery('listUseCases', { params: { engagementId } });
  const describe = useMutation('describeUseCase', { invalidates: ['listUseCases'] });
  const [describing, setDescribing] = useState(false);
  const [words, setWords] = useState('');
  useRefreshWhile((list.data?.useCases ?? []).some((u) => WORKING.has(u.status)), list.refetch, 5000);
  const selected = params.get('useCase');
  return (
    <div className={styles.stack} data-grow-host="">
      <Section title="Use cases" description="Say what you need in your own words. The AI engineer breaks it into building blocks, asks the people who know what it cannot work out, builds, checks figures with you and proposes each piece."
        actions={<Button variant="primary" icon="plus" blocked={describe.blocked} onClick={() => setDescribing(true)}>Describe a use case</Button>}>
        <QueryView query={list} what="Use cases" isEmpty={(d) => d.useCases.length === 0}
          empty={<EmptyState icon="sparkle" title="No use case yet">For example: which deployed systems run a component version an advisory names, and who should patch first.</EmptyState>}>
          {(d) => (
            <DataTable label="Use cases" rows={d.useCases} rowKey={(u) => u.id} rowHref={(u) => hrefWith('/studio/engineer/', { engagement: engagementId, tab: 'usecases', useCase: u.id })} columns={[
              { id: 'what', header: 'Use case', primary: true, cell: (u) => (u.description.length > 120 ? `${u.description.slice(0, 120)}…` : u.description) },
              { id: 'state', header: 'State', width: 'md', cell: (u) => <Badge tone={STATUS[u.status].tone}>{STATUS[u.status].label}</Badge> },
              { id: 'open', header: 'Open questions', width: 'sm', align: 'end', cell: (u) => String(u.questions.filter((q) => q.status === 'open').length) },
              { id: 'built', header: 'Built', width: 'sm', align: 'end', cell: (u) => String(u.pieces.filter((p) => p.status === 'verified').length) },
              { id: 'at', header: 'Changed', width: 'sm', sortValue: (u) => u.updatedAt, cell: (u) => <Time value={u.updatedAt} /> },
            ]} />
          )}
        </QueryView>
      </Section>
      {selected !== null ? <UseCaseDetail key={selected} useCaseId={selected} onProposals={onProposals} /> : null}
      <Dialog open={describing} onClose={() => setDescribing(false)} title="Describe a use case" size="md" busy={describe.pending}>
        <form className={styles.form} onSubmit={async (e) => {
          e.preventDefault();
          const r = await describe.run({ params: { engagementId }, body: { description: words.trim() } });
          if (r.ok) { setDescribing(false); setWords(''); set({ useCase: r.data.id }); say('The AI engineer is reading it; its questions come here'); }
        }}>
          <TextArea label="What do you need?" rows={6} required value={words} onChange={(e) => setWords(e.target.value)}
            hint="In your own words: what you want to see or decide, and for whom. It asks about anything it cannot work out." />
          {describe.error !== undefined ? <ErrorMessage error={describe.error} /> : null}
          <FormActions><Button onClick={() => setDescribing(false)}>Cancel</Button><Button type="submit" variant="primary" disabled={words.trim().length < 10} pending={describe.pending}>Describe it</Button></FormActions>
        </form>
      </Dialog>
    </div>
  );
}

/** The questions waiting on the caller, from every use case: where a passed-on question's notification leads. */
export function MyQuestions() {
  const mine = useQuery('listMyUseCaseQuestions', {});
  if (mine.data === undefined || mine.data.questions.length === 0) return null;
  return (
    <Section title={`Questions for you (${mine.data.questions.length})`} description="The AI engineer is waiting on these to build what was asked for.">
      <ol className={styles.plainList}>{mine.data.questions.map((q) => <QuestionCard key={q.id} question={q} description={q.description} />)}</ol>
    </Section>
  );
}
