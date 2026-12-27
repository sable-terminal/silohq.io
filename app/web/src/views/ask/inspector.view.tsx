'use client';

// The inspector beside the conversation (the Ask workspace, 3 Dec 2026): for the answer chosen, what a person checks
// before trusting it, out of the way until wanted. Each section reads what the engine already returned:
// - where it came from: each system read and when (the result's lineage);
// - what shaped it: the period, what was counted once, what was read from text, what was not visible (the result's context);
// - how Silo worked it out: the plan in words (the compiled plan);
// - what it connects: the types it read and the links it followed (the plan's nodes and hops);
// - the details: when it was asked, what it was charged, the steps it took (asked this session).
// Nothing is computed here that the engine did not state.

import { Fragment } from 'react';
import { IconButton } from '../../components/button.component.tsx';
import { Icon } from '../../components/icon.component.tsx';
import { ErrorMessage, Loading } from '../../components/states.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useQuery } from '../../data/query.data.ts';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { contextOf } from '../../results/prose.result.ts';
import { useResultNames } from '../../results/result.result.tsx';
import { formatDateTime, plural } from '../../utils/format.util.ts';
import { TurnPlanWords } from './plan.view.tsx';
import { stageText, workedOf } from './thread.view.tsx';
import styles from './ask.view.module.css';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={styles.inspectorSection}>
      <h3 className={styles.inspectorTitle}>{title}</h3>
      {children}
    </section>
  );
}

/** WS4: a layer folded away until it is wanted. */
function Layer({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details className={styles.inspectorSection}>
      <summary className={styles.inspectorTitle}>{title}</summary>
      {children}
    </details>
  );
}

export function AskInspector({ threadId, sequence, onClose }: { threadId: string; sequence: number; onClose: () => void }) {
  const thread = useQuery('readAskThread', { params: { threadId } });
  const turn = thread.data?.turns.find((t) => t.sequence === sequence);
  const result = useQuery('readResult', turn?.resultRef == null ? null : { params: { queryId: turn.resultRef } }, { staleMs: 10 * 60_000 });
  const plan = useQuery('readCompiledPlan', turn?.manifestId == null ? null : { params: { planId: turn.manifestId } }, { staleMs: 30 * 60_000 });
  const names = useResultNames();
  const { lookup } = useVocabulary();
  const took = turn === undefined ? undefined : workedOf(turn.id);

  // The systems read, each with when it was last read for this answer.
  const sources = new Map<string, string>();
  for (const l of result.data?.lineage ?? []) for (const s of l.sources) if ((sources.get(s.connectionId) ?? '') < s.readAt) sources.set(s.connectionId, s.readAt);
  const shaped = result.data === undefined ? [] : contextOf(result.data, names).filter((s) => !s.startsWith('Read from '));
  const nodes = plan.data?.plan.nodes ?? [];
  const hops = plan.data?.plan.hops ?? [];
  /** A link as read from the side the plan followed it from: its forward name from its from type, its reverse name otherwise. */
  const linkName = (linkTypeId: string, _from: number, fromTypeId: string | undefined): string => {
    const link = lookup?.links.get(linkTypeId);
    if (link === undefined) return 'a link you cannot see';
    return link.fromTypeId === fromTypeId ? link.forwardName : link.reverseName;
  };

  return (
    <aside className={styles.inspector} aria-label="Inspector">
      <div className={styles.inspectorHead}>
        <span className={styles.inspectorHeading}><Icon name="eye" size={15} />About this answer</span>
        <IconButton size="sm" icon="close" label="Close the inspector" onClick={onClose} />
      </div>
      {thread.data === undefined ? <Loading label="Reading" block={false} /> : turn === undefined ? <p className="muted">That turn is no longer in the thread.</p> : (
        <div className={styles.inspectorBody}>
          {turn.resultRef !== null ? (
            <Section title="Where it came from">
              {result.data === undefined ? (result.status === 'error' ? <p className={styles.muted}>Its result has expired: run it again to see where it was read.</p> : <Loading label="Reading" block={false} />) : (
                sources.size === 0 ? <p className={styles.muted}>No system was read for it.</p> : (
                  <ul className={styles.inspectorList}>
                    {[...sources.entries()].map(([id, at]) => (
                      <li key={id}><Icon name="plug" size={13} /><span>{names.connection(id) ?? 'A connection you may not see'}</span><span className={styles.muted}>{formatDateTime(at)}</span></li>
                    ))}
                  </ul>
                )
              )}
              {turn.incompleteSources.length > 0 ? <p className={styles.inspectorWarn}>{plural(turn.incompleteSources.length, 'system')} did not answer in time: the answer may be incomplete.</p> : null}
            </Section>
          ) : null}
          {shaped.length > 0 ? (
            <Section title="What shaped it">
              <ul className={styles.inspectorNotes}>{shaped.map((s, i) => <li key={i}>{s}</li>)}</ul>
            </Section>
          ) : null}
          {nodes.length > 0 ? (
            <Section title="What it connects">
              <ol className={styles.inspectorPath} aria-label="The types it read and the links it followed">
                {nodes.map((n, i) => {
                  const hop = hops.find((h) => h.to === i);
                  return (
                    <Fragment key={i}>
                      {hop !== undefined ? <li className={styles.inspectorLink}>{linkName(hop.linkTypeId, hop.from, nodes[hop.from]?.objectTypeId)}</li> : null}
                      <li className={styles.inspectorNode}><Icon name="object" size={13} />{n.objectTypeId !== undefined ? lookup?.typeName(n.objectTypeId, true) ?? 'A type you may not see' : 'Everything sharing an interface'}</li>
                    </Fragment>
                  );
                })}
              </ol>
            </Section>
          ) : null}
          {turn.manifestId !== null ? (
            <Section title="How Silo worked it out">
              {plan.data !== undefined ? <TurnPlanWords plan={plan.data.plan} threadId={threadId} sequence={sequence} /> : plan.status === 'error' ? <ErrorMessage error={plan.error} /> : <Loading label="Reading the plan" block={false} />}
            </Section>
          ) : null}
          {result.data !== undefined ? (() => {
            const r = result.data;
            const masked = r.lineage.reduce((n, l) => n + l.coverage.masked, 0);
            const redacted = r.lineage.reduce((n, l) => n + l.coverage.redacted, 0);
            const index = r.lineage.find((l) => l.servedBy !== undefined)?.servedBy ?? r.lineage.find((l) => l.narrowedBy !== undefined)?.narrowedBy;
            return (
              <>
                <Layer title="Your access">
                  <p>Read as you: only the systems, records and fields you may see.{r.reduced ? '' : ' Nothing in it was masked or redacted for you.'}</p>
                  {r.reduced ? <p className={styles.inspectorWarn}>Your access changed it: {masked > 0 ? plural(masked, 'value') + ' masked' : ''}{masked > 0 && redacted > 0 ? ' and ' : ''}{redacted > 0 ? plural(redacted, 'value') + ' redacted' : ''}{masked + redacted === 0 ? 'some values were masked or redacted' : ''} by a field policy.</p> : null}
                  <p className={styles.muted}>What you may not see at all is left out and never named, so someone with other access may see more.</p>
                </Layer>
                <Layer title="When it was worked out">
                  <dl className={styles.inspectorFacts}>
                    <dt>Worked out</dt><dd><Time value={r.computedAt} exact /></dd>
                    <dt>How</dt><dd>{r.cached ? 'From a recent run of the same question' : 'Read from the systems then'}</dd>
                    {index !== undefined ? <><dt>Objects from</dt><dd>{'kind' in index && index.kind === 'warehouse' ? 'The Warehouse' : 'The Object Index'}, as of <Time value={index.asOf} exact /></dd></> : null}
                    {r.branch !== undefined ? <><dt>Model</dt><dd>A {r.branch.kind} branch, not the main model</dd></> : null}
                  </dl>
                </Layer>
              </>
            );
          })() : null}
          <Section title="Details">
            <dl className={styles.inspectorFacts}>
              <dt>Asked</dt><dd><Time value={turn.createdAt} exact /></dd>
              <dt>Charged</dt><dd>{turn.tokensCharged > 0 ? plural(turn.tokensCharged, 'token') : 'Not charged'}</dd>
              {took !== undefined ? <><dt>Took</dt><dd>{Math.max(1, Math.round(took.ms / 1000))}s, {plural(took.stages.length, 'step')}</dd></> : null}
              {turn.manifestId !== null ? <><dt>Plan</dt><dd className={styles.mono}>{turn.manifestId.slice(0, 8)}</dd></> : null}
            </dl>
            {took !== undefined && took.stages.length > 0 ? (
              <ol className={styles.inspectorSteps}>{took.stages.map((st) => <li key={st.stage}><Icon name="check" size={11} />{stageText(st.stage, turn.tokensCharged >= 3, true)}</li>)}</ol>
            ) : null}
          </Section>
        </div>
      )}
    </aside>
  );
}
