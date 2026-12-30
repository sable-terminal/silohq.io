'use client';

// A scenario's possible responses side by side (ENG-562), in the Ask thread where the scenario was started and on the
// scenario's own page: each branch of it, by what its latest opening reached (counted from the run as stored) and by what
// its staged Actions would do to the organisation's metrics about the records they change, each worked out again with
// those changes (the simulation service prices them). Nothing is estimated here.

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button } from '../../components/button.component.tsx';
import { ErrorMessage, Loading } from '../../components/states.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { formatNumber, plural } from '../../utils/format.util.ts';
import { metricValue } from '../ontology/metricWords.view.ts';
import { seconds } from './words.view.ts';
import styles from './responses.view.module.css';

/** An ISO 8601 duration in seconds ("P1DT2H" is 93600); undefined where it is not one. */
function secondsOf(iso: string): number | undefined {
  const m = /^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(iso);
  if (m === null) return undefined;
  const [, w, d, h, min, s] = m.map((x) => Number(x ?? 0));
  return w! * 604_800 + d! * 86_400 + h! * 3_600 + min! * 60 + s!;
}

type Comparison = NonNullable<ReturnType<typeof useQuery<'compareSimulationResponses'>>['data']>;
type Disruption = Comparison['baseline'];

const VERDICT_WORDS = { better: 'better', worse: 'worse', unchanged: 'no change' } as const;

/**
 * The scenario's possible responses side by side (ENG-562): each branch of it, by what its latest opening reached (counted
 * from the run as stored) and by what its staged Actions would do to the organisation's metrics about the records they
 * change, each worked out again with those changes. Against the scenario with no response. Nothing is estimated here: a
 * response not simulated says so, with the button that simulates it (charged as a re-run), and a metric that cannot be
 * worked out with a response says why.
 */
export function ResponsesCompared({ scenarioId }: { scenarioId: string }) {
  // ENG-821: read again every few seconds while a response is being simulated, until it is.
  const [walking, setWalking] = useState(false);
  const compared = useQuery('compareSimulationResponses', { params: { scenarioId } }, walking ? { refreshMs: 3_000 } : {});
  const anyWalking = compared.data?.responses.some((r) => r.simulating) === true;
  useEffect(() => setWalking(anyWalking), [anyWalking]);
  const simulate = useMutation('openSimulationBranch', { invalidates: ['compareSimulationResponses', 'readSimulationBranch', 'listSimulationBranches'] });
  const say = useToast();
  const c = compared.data;
  if (compared.status === 'loading' && c === undefined) return <Loading label="Comparing the responses" block={false} />;
  if (c === undefined) return compared.error !== undefined ? <ErrorMessage error={compared.error} /> : null;
  if (c.responses.length === 0) return null;

  const simulateIt = (branchId: string, name: string) => void simulate.run({ params: { branchId } }).then((r) => {
    if (r.ok) say(`${name} simulated: what it reaches is in the comparison`);
  });
  const longest = (d: Disruption) => (d === null || d.longestDelay === null ? '—' : (() => {
    const s = secondsOf(d.longestDelay);
    return s === undefined ? d.longestDelay : seconds(s);
  })());
  const rows: { label: string; of: (d: NonNullable<Disruption>) => string }[] = [
    { label: 'Reached', of: (d) => formatNumber(d.reached) },
    { label: 'Fail', of: (d) => formatNumber(d.fails) },
    { label: 'Delayed', of: (d) => formatNumber(d.delayed) },
    { label: 'Constrained', of: (d) => formatNumber(d.constrained) },
    { label: 'Out for a period', of: (d) => formatNumber(d.unavailable) },
    { label: 'Longest delay', of: (d) => longest(d) },
  ];
  const disruptionCell = (d: Disruption, key: string, label: string, of: (d: NonNullable<Disruption>) => string) => (
    <td key={key} className={styles.mono}>{d === null || d.status !== 'completed' ? '—' : of(d)}{label === 'Reached' && d?.bounded ? ' (bounded)' : ''}</td>
  );
  const unpriced = c.responses.flatMap((r) => r.prices.filter((p) => p.unpriced !== null).map((p) => ({ response: r.name, metric: c.metrics.find((m) => m.metricId === p.metricId)?.displayName ?? 'A metric', why: p.unpriced! })));
  const notChecked = c.responses.flatMap((r) => r.notPriced.map((n) => ({ response: r.name, why: n.reason })));
  const stale = [c.baseline, ...c.responses.map((r) => r.disruption)].some((d) => d?.graphChanged === true);

  return (
    <section className={styles.responses} aria-label="Possible responses compared">
      <p className={styles.kicker}>Possible responses</p>
      <div className={styles.responsesScroll}>
        <table className={styles.responsesTable}>
          <caption className="visually-hidden">Each possible response against no response: what it disrupts, and what it does to the metrics it moves</caption>
          <thead>
            <tr>
              <th scope="col"><span className="visually-hidden">Measure</span></th>
              <th scope="col">No response</th>
              {c.responses.map((r) => (
                <th scope="col" key={r.branchId}>
                  <span className={styles.responseName}>{r.name}</span>
                  <span className={styles.responseMeta}>{plural(r.staged, 'staged Action')}{r.status !== 'open' ? ` · ${r.status.replace('_', ' ')}` : ''}</span>
                  {r.disruption === null ? (
                    <Button size="sm" variant="ghost" icon="play" pending={simulate.pending} blocked={simulate.blocked} onClick={() => simulateIt(r.branchId, r.name)}>Simulate</Button>
                  ) : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr className={styles.responsesGroup}><th scope="rowgroup" colSpan={c.responses.length + 2}>What it disrupts</th></tr>
            {rows.map((row) => (
              <tr key={row.label}>
                <th scope="row">{row.label}</th>
                {disruptionCell(c.baseline, 'baseline', row.label, row.of)}
                {c.responses.map((r) => (r.disruption === null
                  ? <td key={r.branchId} className={styles.muted} {...(r.simulating && row.label === 'Reached' ? { role: 'status' } : {})}>{row.label !== 'Reached' ? '' : r.simulating ? 'Being simulated…' : 'Not simulated'}</td>
                  : disruptionCell(r.disruption, r.branchId, row.label, row.of)))}
              </tr>
            ))}
            <tr className={styles.responsesGroup}><th scope="rowgroup" colSpan={c.responses.length + 2}>What it does to your metrics</th></tr>
            {c.metrics.length === 0 ? (
              <tr><td colSpan={c.responses.length + 2} className={styles.muted}>
                No metric is about what these responses change, so there is nothing to price them by. <Link href="/ontology/metrics/">Define a metric</Link> for what matters here, and they are priced by it.
              </td></tr>
            ) : c.metrics.map((m) => (
              <tr key={m.metricId}>
                <th scope="row">{m.displayName}{m.target !== null ? <span className={styles.responseMeta}>Target {m.better === 'higher' ? 'at least' : 'at most'} {metricValue(m.target, m.unit)}</span> : null}</th>
                <td className={styles.mono}>{m.refused !== null ? <span className={styles.muted} title={m.refused}>Not worked out</span> : metricValue(m.now, m.unit)}</td>
                {c.responses.map((r) => {
                  const p = r.prices.find((x) => x.metricId === m.metricId);
                  if (p === undefined || p.records === 0) return <td key={r.branchId} className={styles.muted}>Untouched</td>;
                  if (p.unpriced !== null) return <td key={r.branchId} className={styles.muted} title={p.unpriced}>Not priced</td>;
                  const sign = p.change === null || p.change === 0 ? '' : p.change > 0 ? '+' : '−';
                  return (
                    <td key={r.branchId} className={styles.mono}>
                      {metricValue(p.withResponse, m.unit)}
                      {p.change !== null && p.change !== 0 ? <span className={styles.responseChange}> ({sign}{metricValue(Math.abs(p.change), m.unit)})</span> : null}
                      {p.verdict !== null ? <span className={p.verdict === 'better' ? styles.verdictBetter : p.verdict === 'worse' ? styles.verdictWorse : styles.responseMeta}> {VERDICT_WORDS[p.verdict]}</span> : null}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {stale ? <p className={styles.warn} role="note">The dependency graph has changed since some of these ran: simulate them again to compare like with like.</p> : null}
      {unpriced.length > 0 || notChecked.length > 0 ? (
        <ul className={styles.responsesNotes} aria-label="Not priced, and why">
          {notChecked.map((n, i) => <li key={`n${i}`}>{n.response}: a staged Action was not checked just now ({n.why}), so it is not in the prices.</li>)}
          {unpriced.map((u, i) => <li key={`u${i}`}>{u.response}, {u.metric}: not priced, because {u.why}.</li>)}
        </ul>
      ) : null}
      <p className={styles.meta}>Prices are your metrics worked out with each response's staged Actions laid over the records they change, as you may see them · <Time value={c.computedAt} /></p>
      {simulate.error !== undefined ? <ErrorMessage error={simulate.error} /> : null}
    </section>
  );
}
