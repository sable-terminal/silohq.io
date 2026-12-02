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
      <p className={styles.muted}>
        Written by Silo&rsquo;s AI from {whole ? 'the' : 'the first'} {plural(rowsRead, 'record')} of this answer{whole ? '' : ' (the rest are in Table)'}. Check its figures against Table before you rely on them.
      </p>
    </section>
  );
}
