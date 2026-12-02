'use client';

// An answer put into words by Silo's AI (Tommy, 2026-12-02: "summary could be more in depth, allow the AI to put it into
// words so that I can discuss it further"): what it shows, what stands out, and questions to ask next, written from the
// answer's own records (its first page) when Summary is opened, once per answer, and said to be the AI's. A question to
// ask next is asked in the same thread where the page can ask (AskNext), so the discussion carries on there.

import { createContext, useContext, useEffect, useState } from 'react';
import { Button } from '../components/button.component.tsx';
import { ErrorMessage, Loading } from '../components/states.component.tsx';
import { useData } from '../data/query.data.ts';
import type { Output } from '../api/client.api.ts';
import { plural } from '../utils/format.util.ts';
import styles from './result.result.module.css';

type Written = Output<'narrateResult'>;

/** Where the page can ask a question in the same thread (Ask's thread); absent, the questions are listed to copy. */
export const AskNext = createContext<((question: string) => void) | undefined>(undefined);

/** Written once per answer while the page is open: opening Summary again shows the same words, sent nothing again. */
const written = new Map<string, Promise<Written>>();

const refusedWords = (error: unknown): string | undefined => {
  const code = (error as { code?: string } | null)?.code;
  if (code === 'model.ai_text_off') return 'Silo\'s AI is not to read records from one of the systems this answer comes from (its super admin switched it off), so it is not put into words.';
  if (code === 'query.result_gone') return 'This answer has expired: run it again to have it put into words.';
  return undefined;
};

type Asked = { question: string; state: 'asking' | 'answered' | 'not answered'; queryId?: string };

/**
 * "Can the AI reason with my results?" (Tommy, 2026-12-02): Silo asks the questions its AI suggested, as the person, then
 * its AI reasons through the answer and theirs together on the strongest route: the conclusion, what it rests on, what to
 * do, and what the answers cannot tell. Each question asked is listed with how it went.
 */
function ReasonItThrough({ queryId, question, followUps }: { queryId: string; question?: string | undefined; followUps: readonly string[] }) {
  const { api } = useData();
  const [asked, setAsked] = useState<Asked[]>([]);
  const [stage, setStage] = useState<'idle' | 'asking' | 'reasoning' | 'done'>('idle');
  const [data, setData] = useState<Written | undefined>();
  const [error, setError] = useState<unknown>();
  const start = async () => {
    setError(undefined);
    setData(undefined);
    const questions = followUps.slice(0, 3);
    let state: Asked[] = questions.map((q) => ({ question: q, state: 'asking' }));
    setAsked(state);
    setStage('asking');
    await Promise.all(questions.map(async (q, i) => {
      let next: Asked;
      try {
        const out = await api.call('compileQuestion', { body: { question: q, execute: true } }) as { outcome: string; result?: { queryId: string } };
        next = out.outcome === 'answer' && out.result !== undefined ? { question: q, state: 'answered', queryId: out.result.queryId } : { question: q, state: 'not answered' };
      } catch {
        next = { question: q, state: 'not answered' };
      }
      state = state.map((a, j) => (j === i ? next : a));
      setAsked(state);
    }));
    setStage('reasoning');
    try {
      const related = state.filter((a) => a.queryId !== undefined).map((a) => ({ queryId: a.queryId!, question: a.question }));
      setData(await api.call('narrateResult', { params: { queryId }, body: { ...(question === undefined ? {} : { question: question.slice(0, 2_000) }), mode: 'reason', related } }));
      setStage('done');
    } catch (e) {
      setError(e);
      setStage('idle');
    }
  };
  const answered = asked.filter((a) => a.state === 'answered').length;
  return (
    <div className={styles.reasoning}>
      {stage === 'idle' ? (
        <div className={styles.narrativeAsk}>
          <Button variant="primary" icon="sparkle" onClick={() => void start()}>Reason it through</Button>
          <span className={styles.muted}>Silo asks {followUps.length > 1 ? 'the questions above' : 'the question above'}, then its AI reasons across every answer.</span>
        </div>
      ) : null}
      {error !== undefined ? <ErrorMessage error={error} onRetry={() => void start()} /> : null}
      {asked.length > 0 ? (
        <ul className={styles.reasonAsked} aria-label="What Silo asked">
          {asked.map((a, i) => (
            <li key={i}>
              <span className={styles.muted}>{a.state === 'asking' ? 'Asking' : a.state === 'answered' ? 'Answered' : 'Not answered'}:</span> {a.question}
            </li>
          ))}
        </ul>
      ) : null}
      {stage === 'asking' ? <Loading label="Silo is asking your systems" block={false} /> : null}
      {stage === 'reasoning' ? <Loading label={`Silo's AI is reasoning across ${plural(answered + 1, 'answer')}`} block={false} /> : null}
      {data !== undefined ? (
        <section className={styles.reasoned} aria-label="Reasoned through by Silo's AI">
          <h3 className={styles.narrativeTitle}>Reasoned through, across {plural(answered + 1, 'answer')}</h3>
          <p className={styles.reasonHeadline}>{data.narrative.headline}</p>
          {data.narrative.paragraphs.map((p, i) => <p key={i}>{p}</p>)}
          {data.narrative.evidence.length > 0 ? (
            <><h4 className={styles.narrativeHead}>What it rests on</h4><ul className={styles.narrativeList}>{data.narrative.evidence.map((e, i) => <li key={i}>{e}</li>)}</ul></>
          ) : null}
          {data.narrative.actions.length > 0 ? (
            <><h4 className={styles.narrativeHead}>What to do</h4><ol className={styles.narrativeList}>{data.narrative.actions.map((e, i) => <li key={i}>{e}</li>)}</ol></>
          ) : null}
          {data.narrative.caveats.length > 0 ? (
            <><h4 className={styles.narrativeHead}>What the answers cannot tell</h4><ul className={styles.narrativeList}>{data.narrative.caveats.map((e, i) => <li key={i}>{e}</li>)}</ul></>
          ) : null}
          <p className={styles.muted}>Reasoned by Silo&rsquo;s AI from the answers above and the {plural(answered, 'question')} it asked; every figure is one Silo computed. Check the ones you act on.</p>
        </section>
      ) : null}
    </div>
  );
}

export function Narrative({ queryId, question }: { queryId: string; question?: string | undefined }) {
  const { api } = useData();
  const ask = useContext(AskNext);
  const [state, setState] = useState<{ data?: Written; error?: unknown }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    let call = written.get(queryId);
    if (call === undefined) {
      call = api.call('narrateResult', { params: { queryId }, body: question === undefined ? {} : { question: question.slice(0, 2_000) } });
      written.set(queryId, call);
      call.catch(() => written.delete(queryId));
    }
    call.then((data) => { if (live) setState({ data }); }, (error: unknown) => { if (live) setState({ error }); });
    return () => { live = false; };
  }, [api, queryId, question, attempt]);

  if (state.error !== undefined) {
    const words = refusedWords(state.error);
    return (
      <section className={styles.narrative} aria-label="In words, by Silo's AI">
        {words !== undefined ? <p className={styles.muted}>{words}</p>
          : <ErrorMessage error={state.error} onRetry={() => { setState({}); setAttempt(attempt + 1); }} />}
      </section>
    );
  }
  if (state.data === undefined) {
    return <section className={styles.narrative} aria-label="In words, by Silo's AI"><Loading label="Silo's AI is putting this answer into words" block={false} /></section>;
  }
  const { narrative, rowsRead, whole } = state.data;
  return (
    <section className={styles.narrative} aria-label="In words, by Silo's AI">
      <h3 className={styles.narrativeTitle}>In words</h3>
      <p className={styles.lead}>{narrative.headline}</p>
      {narrative.paragraphs.map((p, i) => <p key={i}>{p}</p>)}
      {narrative.observations.length > 0 ? (
        <>
          <h4 className={styles.narrativeHead}>What stands out</h4>
          <ul className={styles.narrativeList}>{narrative.observations.map((o, i) => <li key={i}>{o}</li>)}</ul>
        </>
      ) : null}
      {narrative.followUps.length > 0 ? (
        <>
          <h4 className={styles.narrativeHead}>Ask next</h4>
          <div className={styles.narrativeAsk}>
            {narrative.followUps.map((q, i) => (ask !== undefined
              ? <Button key={i} size="sm" variant="secondary" icon="ask" onClick={() => ask(q)}>{q}</Button>
              : <p key={i} className={styles.muted}>{q}</p>))}
          </div>
        </>
      ) : null}
      {narrative.followUps.length > 0 ? <ReasonItThrough queryId={queryId} question={question} followUps={narrative.followUps} /> : null}
      <p className={styles.muted}>
        Written by Silo&rsquo;s AI from {whole ? 'the' : 'the first'} {plural(rowsRead, 'record')} of this answer{whole ? '' : ' (the rest are in Table)'}. Check its figures against Table before you rely on them.
      </p>
    </section>
  );
}
