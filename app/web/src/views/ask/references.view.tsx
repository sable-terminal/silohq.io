'use client';

// D419: words that refer to an answer, drawn with the answer's own sentence in their place, worked out from its result
// for whoever reads them: the words are the AI's or a person's, the figure never is. In what Ask made and in a report
// kept from it.

import { Fragment } from 'react';
import { useQuery } from '../../data/query.data.ts';
import { proseOf } from '../../results/prose.result.ts';
import { useResultNames } from '../../results/result.result.tsx';
import { shapeOf } from '../../results/structure.result.ts';
import { splitReferences } from './artifactEdit.view.ts';
import styles from './artifact.view.module.css';

/** An answer's first sentence, from its result as the reader may see it. */
function Lead({ resultRef }: { resultRef: string | null | undefined }) {
  const names = useResultNames();
  const result = useQuery('readResult', resultRef === null || resultRef === undefined ? null : { params: { queryId: resultRef } }, { staleMs: 10 * 60_000 });
  if (resultRef === undefined) return <span className={styles.reference}>(an answer no longer here)</span>;
  if (resultRef === null) return <span className={styles.reference}>(its answer&rsquo;s result has expired: run it again to see it)</span>;
  if (result.data === undefined) return <span className={styles.reference}>{result.status === 'error' ? '(its answer could not be read)' : '…'}</span>;
  const sentence = proseOf(result.data, shapeOf(result.data), names)[0] ?? '';
  return <span className={styles.reference} title="Worked out from the answer, for you">{sentence.replace(/\.$/, '')}</span>;
}

/** Text with its references drawn: resultRefOf names each referred answer's result (undefined: no such answer here). */
export function WithReferences({ text, resultRefOf }: { text: string; resultRefOf: (blockId: string) => string | null | undefined }) {
  return <>{splitReferences(text).map((part, i) => (typeof part === 'string' ? <Fragment key={i}>{part}</Fragment> : <Lead key={i} resultRef={resultRefOf(part.ref)} />))}</>;
}
