'use client';

// A finding's fix, followed from the finding (ENG-561). Each finding says its next step: have it fixed (the AI engineer works
// out a fix for every record this can happen to), answer what the AI engineer asks, build it, check its figures, decide what
// it proposes, or done. The fix is followed here, where the finding is: its questions answered, its build asked for and
// its proposals accepted or rejected without going to the AI engineer's own page (which keeps the whole of it, for those who
// want it). A scan states its findings afresh on every run: the fix is found again by what the finding is about.

import Link from 'next/link';
import { useState } from 'react';
import type { Input } from '../../api/client.api.ts';
import { Badge, type Tone } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField, TextArea } from '../../components/field.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation } from '../../data/query.data.ts';
import { plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { GateBanner, Requirements } from '../connect/requirements.view.tsx';
import { QuestionCard } from '../connect/useCases.view.tsx';
import { nextStepOf, undecided, type FindingFix, type NextKind, type NextStep, type Reader } from '../home/fix.view.ts';
import { scanFixDescription, type ScanFinding } from '../home/scan.view.ts';
import styles from './explorer.view.module.css';

/** Everything a fix changes is read again. */
export const FIX_READS = ['listFindingFixes', 'getUseCase', 'listUseCases', 'listMyUseCaseQuestions', 'listFdeProposals'] as const;

export const STEP_TONE: Record<NextKind, Tone> = {
  fix: 'accent', ask: 'neutral', answer: 'warn', build: 'accent', check: 'warn', decide: 'warn', wait: 'info', fixed: 'ok', stopped: 'danger',
};

/** A list row's next step: the reader's to take marked, someone else's or Silo's said quietly. */
export function NextStepLink({ step, href }: { step: NextStep; href: string }) {
  return (
    <Link href={href as never} className={step.yours ? styles.foundNext : styles.foundWaiting} title={step.detail}>
      {step.yours ? 'Next: ' : ''}{step.label}
    </Link>
  );
}

const PIECE: Record<FindingFix['pieces'][number]['kind'], string> = { pipeline: 'Pipeline', app: 'App', action: 'Action', cron: 'Cron', model: 'Organisation model' };
const DECIDED: Record<string, { label: string; tone: Tone }> = {
  accepted: { label: 'Accepted', tone: 'ok' }, accepted_edited: { label: 'Accepted with changes', tone: 'ok' }, rejected: { label: 'Rejected', tone: 'neutral' },
  deferred: { label: 'Deferred', tone: 'warn' }, superseded: { label: 'Replaced', tone: 'neutral' }, withdrawn: { label: 'Withdrawn', tone: 'neutral' },
  expired: { label: 'Expired', tone: 'neutral' }, pending: { label: 'To decide', tone: 'warn' },
};

/** One proposed piece: what it is in words, where it stands, and (still to decide) accept, defer or reject it here. */
function FixPiece({ piece, engagementId }: { piece: FindingFix['pieces'][number]; engagementId: string }) {
  const say = useToast();
  const decide = useMutation('decideFdeProposal', { invalidates: [...FIX_READS] });
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState<NonNullable<Input<'decideFdeProposal'>['body']['reason']>>('not_needed');
  const [note, setNote] = useState('');
  const run = async (body: Input<'decideFdeProposal'>['body'], said: string) => {
    if (piece.proposalId === null) return false;
    const r = await decide.run({ params: { proposalId: piece.proposalId }, body });
    if (r.ok) say(said);
    return r.ok;
  };
  const state = piece.status === 'failed' ? { label: 'Not proposed', tone: 'danger' as Tone } : piece.proposalStatus === null ? undefined : DECIDED[piece.proposalStatus];
  return (
    <li className={styles.fixPiece}>
      <span className={styles.fixPieceText}>
        <span className={styles.row}><Badge tone="neutral">{PIECE[piece.kind]}</Badge><strong>{piece.name}</strong>{state !== undefined ? <Badge tone={state.tone}>{state.label}</Badge> : null}</span>
        <span className={styles.muted}>{piece.failure ?? piece.summary ?? piece.purpose}</span>
      </span>
      {undecided(piece) && piece.kind === 'model' ? (
        // ENG-612: a model change is a decision per type and link (the organisation model's own), each made where they are listed.
        <span className={styles.row}>
          <Link href={hrefWith('/studio/engineer/', { engagement: engagementId, tab: 'proposals', status: 'pending' }) as never}>Decide its types and links</Link>
        </span>
      ) : undecided(piece) ? (
        <span className={styles.row}>
          <Button size="sm" variant="primary" pending={decide.pending} blocked={decide.blocked}
            onClick={() => void run({ decision: 'accept' }, piece.kind === 'action' ? 'Accepted: the Action can be used, each change staged for approval' : 'Accepted: it is yours now')}>Accept</Button>
          {piece.proposalStatus === 'pending' ? <Button size="sm" variant="ghost" blocked={decide.blocked} onClick={() => void run({ decision: 'defer' }, 'Deferred: it waits for later')}>Later</Button> : null}
          <Button size="sm" variant="ghost" blocked={decide.blocked} onClick={() => setRejecting(true)}>Reject</Button>
          <Link href={hrefWith('/studio/engineer/', { engagement: engagementId, tab: 'proposals', proposal: piece.proposalId ?? undefined, status: 'all' }) as never} className={styles.muted}>Correct it first</Link>
        </span>
      ) : null}
      {decide.error !== undefined ? <ErrorMessage error={decide.error} /> : null}
      <Dialog open={rejecting} onClose={() => setRejecting(false)} title={`Reject ${piece.name}`} size="sm" busy={decide.pending}>
        <form className={styles.stack} onSubmit={async (event) => {
          event.preventDefault();
          if (await run({ decision: 'reject', reason, ...(note.trim() !== '' ? { note: note.trim() } : {}) }, 'Rejected')) setRejecting(false);
        }}>
          <SelectField label="Why" value={reason} onChange={(e) => setReason(e.target.value as typeof reason)} options={[
            { value: 'not_needed', label: 'Not needed' }, { value: 'wrong', label: 'Wrong' }, { value: 'duplicate', label: 'We already have it' },
            { value: 'out_of_scope', label: 'Not what was asked' }, { value: 'unclear', label: 'Unclear' }, { value: 'other', label: 'Something else' },
          ]} />
          <TextArea label="Note (optional)" rows={3} value={note} onChange={(e) => setNote(e.target.value)} hint="Tells the AI engineer what to propose next time." />
          <FormActions><Button onClick={() => setRejecting(false)}>Cancel</Button><Button type="submit" variant="danger" pending={decide.pending}>Reject</Button></FormActions>
        </form>
      </Dialog>
    </li>
  );
}

/**
 * The finding's next step, marked, with the one thing to do about it; then, once a fix was asked for, the fix itself: what
 * the AI engineer asks, what it built and proposed, each decided here.
 */
export function FindingNextStep({ findingId, scan, fix, reader, engagementId, onAsk, onWatch, watching }: {
  findingId: string; scan: ScanFinding | undefined; fix: FindingFix | undefined; reader: Reader; engagementId: string | undefined;
  onAsk: () => void; onWatch: (() => void) | undefined; watching: boolean;
}) {
  const say = useToast();
  const describe = useMutation('describeUseCase', { invalidates: [...FIX_READS] });
  const build = useMutation('buildUseCase', { invalidates: [...FIX_READS] });
  const abandon = useMutation('abandonUseCase', { invalidates: [...FIX_READS] });
  const step = nextStepOf(fix, reader);
  const askForFix = async () => {
    if (engagementId === undefined || scan === undefined) return;
    const out = await describe.run({ params: { engagementId }, body: { description: scanFixDescription(scan), findingId } });
    if (out.ok) say('Asked: the AI engineer is reading it. Its questions, and then the fix it proposes, come here');
  };
  const live = fix !== undefined && fix.status !== 'abandoned';
  const before = live ? fix.questions.filter((q) => q.phase === 'before_build') : [];
  const figures = live ? fix.questions.filter((q) => (q.phase === 'figure' || q.phase === 'acceptance') && q.status === 'open') : [];
  const action = (() => {
    switch (step.kind) {
      case 'fix': return scan === undefined ? null
        : <Button variant="primary" icon="sparkle" pending={describe.pending} blocked={describe.blocked} onClick={() => void askForFix()}>{step.label}</Button>;
      case 'stopped': return scan !== undefined && reader.canFix
        ? <Button variant="primary" icon="sparkle" pending={describe.pending} blocked={describe.blocked} onClick={() => void askForFix()}>Ask for it again</Button> : null;
      case 'build': return (
        <Button variant="primary" icon="play" pending={build.pending} blocked={build.blocked} onClick={async () => {
          const r = await build.run({ params: { useCaseId: fix!.id } });
          if (r.ok) say('Building: it drafts each piece, tries it, and checks it with you');
        }}>{fix!.status === 'blocked' ? 'Build it again' : 'Build the fix'}</Button>);
      case 'ask': return <Button variant="primary" icon="ask" onClick={onAsk}>Ask about it</Button>;
      case 'fixed': return onWatch !== undefined && !watching ? <Button onClick={onWatch}>Watch it, in case it comes back</Button> : null;
      default: return null;
    }
  })();
  return (
    <>
      <section className={styles.next} aria-label="Next step" data-tone={STEP_TONE[step.kind]}>
        <span className={styles.row}><span className={styles.nextLabel}>Next step</span><strong>{step.label}</strong></span>
        <span className={styles.muted}>{step.detail}</span>
        {action !== null ? <span className={styles.row}>{action}</span> : null}
        {describe.error !== undefined ? <ErrorMessage error={describe.error} /> : null}
        {build.error !== undefined ? <ErrorMessage error={build.error} /> : null}
      </section>
      {live ? (
        <Section title="Fixing it" description={fix.plan?.summary ?? 'The AI engineer is working out how to fix this for every record it can happen to.'}
          actions={<>
            {engagementId !== undefined ? <Link href={hrefWith('/studio/engineer/', { engagement: engagementId, tab: 'usecases', useCase: fix.id }) as never} className={styles.muted}>All of it, in the AI engineer</Link> : null}
            {fix.status !== 'presented' ? <Button size="sm" variant="ghost" pending={abandon.pending} blocked={abandon.blocked} onClick={async () => {
              const r = await abandon.run({ params: { useCaseId: fix.id } });
              if (r.ok) say('Stopped: nothing was changed');
            }}>Stop it</Button> : null}
          </>}>
          {fix.failure !== null ? <Banner tone="danger" title="It stopped">{fix.failure}</Banner> : null}
          <GateBanner u={fix} />
          {abandon.error !== undefined ? <ErrorMessage error={abandon.error} /> : null}
          {fix.plan !== null && fix.plan.gaps.length > 0 ? (
            <Banner tone="warn" title="What your systems do not hold">
              <ul className={styles.plainList}>{fix.plan.gaps.map((g, i) => <li key={i}><strong>{g.what}</strong>: {g.why}</li>)}</ul>
            </Banner>
          ) : null}
          <Requirements u={fix} />
          {before.length > 0 ? (
            <div className={styles.stack}>
              <h3 className={styles.subheading}>What it asks</h3>
              <ol className={styles.plainList}>{before.map((q) => <QuestionCard key={q.id} question={q} />)}</ol>
            </div>
          ) : null}
          {figures.length > 0 ? (
            <div className={styles.stack}>
              <h3 className={styles.subheading}>Checks before anything is proposed</h3>
              <ol className={styles.plainList}>{figures.map((q) => <QuestionCard key={q.id} question={q} />)}</ol>
            </div>
          ) : null}
          {fix.pieces.length > 0 && engagementId !== undefined ? (
            <div className={styles.stack}>
              <h3 className={styles.subheading}>{fix.status === 'presented' ? `What it proposes (${plural(fix.pieces.length, 'piece')})` : 'What it has built so far'}</h3>
              <ul className={styles.fixPieces}>{fix.pieces.map((p) => <FixPiece key={p.name} piece={p} engagementId={engagementId} />)}</ul>
            </div>
          ) : null}
        </Section>
      ) : null}
    </>
  );
}
