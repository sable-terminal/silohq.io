'use client';

// What Silo asks while a system is set up (D409; Tommy, 2026-12-02: "ask during the setup like how you ask mid way
// through writing code"): one question at a time, Silo's AI's suggestion filled in, confirmed or corrected on the spot,
// then the next. Three kinds: plain names for a type's abbreviated columns, what the codes in a coded column mean, and
// (D417) whether a column holds another type's keys, where Silo found it from the values but would not link them alone.
// Nothing changes until the person confirms; each answer is their own change to the model, undoable from Model history.

import NextLink from 'next/link';
import { useCallback, useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Button } from '../../components/button.component.tsx';
import { TextField } from '../../components/field.component.tsx';
import { Panel } from '../../components/page.component.tsx';
import { ErrorMessage, Loading } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useData, useMutation, usePermit, useQuery } from '../../data/query.data.ts';
import { Time } from '../../components/time.component.tsx';
import { isActive, useJobFor, useWhenDone } from '../../shell/jobs.shell.tsx';
import styles from './connect.view.module.css';

type Question = Output<'listConnectionSetupQuestions'>['questions'][number];

const records = (n: number) => `${n.toLocaleString('en-GB')} record${n === 1 ? '' : 's'}`;

function Codes({ question, onAnswer, onSkip, pending }: {
  question: Extract<Question, { kind: 'codes' }>; pending: boolean;
  onAnswer: (codes: { code: string; meaning: string }[]) => void; onSkip: () => void;
}) {
  const [meanings, setMeanings] = useState<Record<string, string>>(Object.fromEntries(question.codes.map((c) => [c.code, c.suggested ?? ''])));
  const blank = question.codes.some((c) => (meanings[c.code] ?? '').trim() === '');
  return (
    <form className={styles.form} onSubmit={(e) => { e.preventDefault(); if (!blank) onAnswer(question.codes.map((c) => ({ code: c.code, meaning: meanings[c.code]!.trim() }))); }}>
      <p>
        In <strong>{question.typeName}</strong>, <strong>{question.propertyName}</strong> (<span className={styles.mono}>{question.field}</span>) holds
        {' '}{question.codes.length === 1 ? 'a code' : `${question.codes.length} codes`}. What does each mean?
      </p>
      <div className={styles.stack}>
        {question.codes.map((c) => (
          <div key={c.code} className={styles.row}>
            <span className={styles.mono} style={{ minWidth: 72 }}>{c.code}</span>
            <TextField label={`What ${c.code} means`} hideLabel value={meanings[c.code] ?? ''} maxLength={200}
              onChange={(e) => setMeanings({ ...meanings, [c.code]: e.target.value })} placeholder="What it means" />
            <span className={styles.muted}>{records(c.records)}</span>
          </div>
        ))}
      </div>
      <div className={styles.row}>
        <Button type="submit" variant="primary" pending={pending} disabled={blank}>Confirm</Button>
        <Button variant="secondary" onClick={onSkip}>Skip for now</Button>
        {blank ? <span className={styles.muted}>Give every code a meaning to confirm.</span> : null}
      </div>
    </form>
  );
}

function Link({ question, onAnswer, onSkip, pending }: {
  question: Extract<Question, { kind: 'link' }>; pending: boolean; onAnswer: (holds: boolean) => void; onSkip: () => void;
}) {
  return (
    <div className={styles.stack}>
      <p>
        Does <strong>{question.holder.field}</strong> in <strong>{question.holder.typeName}</strong> name <strong>{question.target.typeName}</strong>
        {' '}(by their {question.target.field}){question.across ? ', in another system' : ''}? If it does, Silo links them, so you can go from one to the other and ask across both.
      </p>
      {question.evidence.length > 0 ? <ul className={styles.plainList}>{question.evidence.map((e, i) => <li key={i} className={styles.muted}>{e}</li>)}</ul> : null}
      <div className={styles.row}>
        <Button variant="primary" pending={pending} onClick={() => onAnswer(true)}>Yes, link them</Button>
        <Button variant="secondary" pending={pending} onClick={() => onAnswer(false)}>No</Button>
        <Button variant="ghost" onClick={onSkip}>Skip for now</Button>
      </div>
    </div>
  );
}

/** ENG-814: records that look like ones Silo already has from another system: the same kind of record, or not? */
function Same({ question, onAnswer, onSkip, pending }: {
  question: Extract<Question, { kind: 'same' }>; pending: boolean; onAnswer: (same: boolean) => void; onSkip: () => void;
}) {
  return (
    <div className={styles.stack}>
      <p>
        Are these <strong>{question.type.typeName}</strong> the same kind of record as your <strong>{question.existing.typeName}</strong>
        {' '}(from {question.existing.systems.join(' and ')})? If they are, {question.existing.typeName} are read from both from now on, the same one
        in both counted once and where the two disagree shown side by side; {question.type.typeName} stay as they are too.
      </p>
      {question.evidence.length > 0 ? <ul className={styles.plainList}>{question.evidence.map((e, i) => <li key={i} className={styles.muted}>{e}</li>)}</ul> : null}
      <div className={styles.row}>
        <Button variant="primary" pending={pending} onClick={() => onAnswer(true)}>Yes, the same</Button>
        <Button variant="secondary" pending={pending} onClick={() => onAnswer(false)}>No</Button>
        <Button variant="ghost" onClick={onSkip}>Skip for now</Button>
      </div>
    </div>
  );
}

function Names({ question, onAnswer, onSkip, pending }: {
  question: Extract<Question, { kind: 'names' }>; pending: boolean;
  onAnswer: (answer: { names?: { property: string; name: string }[]; record?: { singular: string; plural: string } }) => void; onSkip: () => void;
}) {
  const [names, setNames] = useState<Record<string, string>>(Object.fromEntries(question.items.map((i) => [i.property, i.suggested])));
  const [record, setRecord] = useState(question.record?.suggested ?? { singular: '', plural: '' });
  const blank = question.items.some((i) => (names[i.property] ?? '').trim() === '') || (question.record !== undefined && (record.singular.trim() === '' || record.plural.trim() === ''));
  return (
    <form className={styles.form} onSubmit={(e) => {
      e.preventDefault();
      if (blank) return;
      onAnswer({
        ...(question.items.length === 0 ? {} : { names: question.items.map((i) => ({ property: i.property, name: names[i.property]!.trim() })) }),
        ...(question.record === undefined ? {} : { record: { singular: record.singular.trim(), plural: record.plural.trim() } }),
      });
    }}>
      <p>The system names this table <span className={styles.mono}>{question.table}</span>{question.items.length > 0 ? ' and abbreviates some of its columns' : ''}. Are these names right?</p>
      <div className={styles.stack}>
        {question.record !== undefined ? (
          <div className={styles.row}>
            <span className={styles.muted} style={{ minWidth: 120 }}>One of them is</span>
            <TextField label="What one record is called" hideLabel value={record.singular} maxLength={200} onChange={(e) => setRecord({ ...record, singular: e.target.value })} />
            <span className={styles.muted}>and many are</span>
            <TextField label="What many records are called" hideLabel value={record.plural} maxLength={200} onChange={(e) => setRecord({ ...record, plural: e.target.value })} />
          </div>
        ) : null}
        {question.items.map((i) => (
          <div key={i.property} className={styles.row}>
            <span className={styles.mono} style={{ minWidth: 120 }}>{i.field}</span>
            <TextField label={`Name for ${i.field}`} hideLabel value={names[i.property] ?? ''} maxLength={200}
              onChange={(e) => setNames({ ...names, [i.property]: e.target.value })} />
          </div>
        ))}
      </div>
      <div className={styles.row}>
        <Button type="submit" variant="primary" pending={pending} disabled={blank}>Confirm names</Button>
        <Button variant="secondary" onClick={onSkip}>Skip for now</Button>
      </div>
    </form>
  );
}

/** D414: with nothing left to ask, the next step: Silo looks for what is going wrong across the systems it understands. */
function LookForProblems({ name, answered }: { name: string; answered: number }) {
  const say = useToast();
  // Background work (4 Dec 2026): the scan takes minutes; asked for here, Silo does it and says when it is done.
  const scan = useMutation('startRecognitionScan', { invalidates: ['listMyBackgroundJobs'] });
  const can = usePermit('startRecognitionScan').allowed;
  const job = useJobFor('recognition_scan');
  const { cache } = useData();
  const refresh = useCallback(() => cache.invalidate((n) => n === 'listScanFindings' || n === 'listRecognitionFindings'), [cache]);
  useWhenDone(job, refresh);
  const looking = job !== undefined && isActive(job);
  return (
    <Panel>
      <div className={styles.next}>
        <div>
          <h2 className={styles.subheading}>{answered > 0 ? `Silo has no more questions about ${name}` : `Silo understands ${name}`}</h2>
          <p className={styles.muted}>
            {answered > 0 ? 'Thank you: your answers are in the model, and can be undone from Model history. ' : ''}
            Next, Silo can look across every system it understands for what is going wrong: suppliers getting later, prices creeping up, failures, orders overdue.
          </p>
        </div>
        {can === false ? null : (
          <Button variant="primary" pending={scan.pending || looking} blocked={scan.blocked} onClick={async () => {
            const out = await scan.run({});
            if (out.ok) say('Silo is looking across your systems: what it finds is on Home and in Findings, and it tells you when it is done');
          }}>Look for problems</Button>
        )}
      </div>
      {looking ? <p className={styles.muted} role="status">Silo is looking across your systems. You can leave this page: it carries on, and tells you when it is done.</p> : null}
      {job?.status === 'succeeded' ? <p className={styles.muted} role="status">Looked <Time value={job.finishedAt} />: what it found is on Home and in <NextLink href="/explorer/findings/">Findings</NextLink>.</p> : null}
      {job?.status === 'failed' || job?.status === 'interrupted' ? <p className={styles.muted} role="status">It could not look: {job.failureMessage ?? 'something went wrong'}.</p> : null}
      {scan.error !== undefined ? <ErrorMessage error={scan.error} /> : null}
    </Panel>
  );
}

/** Silo's questions about a live system, once its types are made: one at a time, until none are left. */
export function SetupQuestions({ connectionId, name }: { connectionId: string; name: string }) {
  const say = useToast();
  const read = useQuery('listConnectionSetupQuestions', { params: { connectionId } }, { staleMs: 10 * 60_000 });
  const answer = useMutation('answerConnectionSetupQuestion', { invalidates: ['listConnectionSetupQuestions', 'readOntology', 'readVocabulary'] });
  const [skipped, setSkipped] = useState<string[]>([]);
  const [answered, setAnswered] = useState(0);
  if (read.status === 'error') return <Panel><ErrorMessage error={read.error} onRetry={read.refetch} /></Panel>;
  if (read.data === undefined) return <Panel><Loading label={`Silo is reading ${name} to see what it should ask you`} block={false} /></Panel>;
  const open = read.data.questions.filter((q) => !skipped.includes(q.id));
  if (open.length === 0) return <LookForProblems name={name} answered={answered} />;
  const question = open[0]!;
  const total = answered + open.length;
  const send = async (body: { names?: { property: string; name: string }[]; record?: { singular: string; plural: string } } | { codes: { code: string; meaning: string }[] } | { link: boolean } | { same: boolean }) => {
    const out = await answer.run({ params: { connectionId, questionId: question.id }, body });
    if (!out.ok) return;
    setAnswered(answered + 1);
    say(out.data.outcome === 'applied'
      ? question.kind === 'codes' ? `${question.propertyName} reads as what its codes mean now`
        : question.kind === 'link' ? ('link' in body && body.link ? `${question.holder.typeName} and ${question.target.typeName} are linked now` : 'Left unlinked, as you said')
          : question.kind === 'same' ? ('same' in body && body.same ? `${question.existing.typeName} are read from both systems now` : 'Kept apart, as you said')
          : `${question.record?.suggested.plural ?? question.typeName} have their names now`
      : 'Sent for review: a second person checks changes to this system, as its super admin asked');
  };
  return (
    <Panel>
      <div className={styles.stack}>
        <div>
          <h2 className={styles.subheading}>Silo has a question about {name}</h2>
          <p className={styles.muted}>
            Question {answered + 1} of {total}. {read.data.suggestions === 'suggested' ? 'Silo’s AI has suggested an answer from the names and codes: check it, correct it, and confirm.'
              : read.data.suggestions === 'codes_off' ? 'Silo’s AI may not read this system’s records, so the codes have no suggestions: say what each means.'
                : 'Silo’s AI could not be reached, so there are no suggestions this time.'} Nothing changes until you confirm.
          </p>
        </div>
        {question.kind === 'codes'
          ? <Codes key={question.id} question={question} pending={answer.pending} onAnswer={(codes) => void send({ codes })} onSkip={() => setSkipped([...skipped, question.id])} />
          : question.kind === 'link'
            ? <Link key={question.id} question={question} pending={answer.pending} onAnswer={(holds) => void send({ link: holds })} onSkip={() => setSkipped([...skipped, question.id])} />
            : question.kind === 'same'
              ? <Same key={question.id} question={question} pending={answer.pending} onAnswer={(same) => void send({ same })} onSkip={() => setSkipped([...skipped, question.id])} />
            : <Names key={question.id} question={question} pending={answer.pending} onAnswer={(names) => void send(names)} onSkip={() => setSkipped([...skipped, question.id])} />}
        {answer.error !== undefined ? <ErrorMessage error={answer.error} /> : null}
      </div>
    </Panel>
  );
}
