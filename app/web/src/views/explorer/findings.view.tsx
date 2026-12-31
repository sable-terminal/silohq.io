'use client';

// Findings (spec 38): what Recognition noticed in the person's data, by the score its detectors
// computed. A finding is a computed fact (a statistic against a threshold over a population, with
// the coverage it was computed on), never a judgement. The person dismisses, defers or confirms it
// for themselves (their own model, stage 3: silencing it for them only, never counted); a holder of
// finding.disposition does so for the organisation, which tunes the detector's threshold. Beside
// the list: the outcomes the organisation designated, the associations between findings and
// outcomes, an AI ranking that cites why, and an investigation of a type's anomalies, clusters,
// contradictions or gaps (stated in fixed language, never an accusation). A name screening finding
// (D307) shows why it matched: both parties side by side, the names part by part, and how much
// each field moved the odds.

import Link from 'next/link';
import { useCallback, useMemo, useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge, type Tone } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { Checkbox, FormActions, SelectField, TextField } from '../../components/field.component.tsx';
import { Page, Panel, Properties, Section, Toolbar } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, EmptyState, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { TabPanel, Tabs, useTab, type TabDef } from '../../components/tabs.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useData, useHeldPermissions, useMutation, usePermits, useQuery } from '../../data/query.data.ts';
import { isActive, useJobFor, useWhenDone } from '../../shell/jobs.shell.tsx';
import { nextStepOf } from '../home/fix.view.ts';
import { backSentence, backShort, COME_BACK, comeBackAt, holdsWords, putOffWords, type ComeBack } from '../home/decision.view.ts';
import { scanQuestion, scanSentence, scanStake, scanSubject } from '../home/scan.view.ts';
import { FindingNextStep, NextStepLink } from './findingFix.view.tsx';
import { useFindingFixes, useFixReader } from '../../hooks/findingFixes.hook.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { useVocabulary, type Lookup } from '../../hooks/vocabulary.hook.ts';
import { findingHref, objectHref } from '../../navigation/links.navigation.ts';
import { usePageContext, useWorkspace } from '../../shell/context.shell.tsx';
import { formatNumber, humanise, plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import styles from './explorer.view.module.css';
import { Tutorial } from '../tutorial.view.tsx';
import { useAction } from '../../hooks/action.hook.ts';
import { firstByGroup, learnedOf, useLearning } from '../../hooks/learning.hook.ts';

type Finding = Output<'readRecognitionFinding'>;
type Disposition = 'confirmed' | 'deferred' | 'dismissed';

const DISPOSITION: Record<Disposition, { label: string; tone: Tone }> = {
  confirmed: { label: 'Confirmed', tone: 'ok' }, deferred: { label: 'Put off', tone: 'warn' }, dismissed: { label: 'Dismissed', tone: 'neutral' },
};
/** The button that makes each decision. */
const DECIDE: Record<Disposition, string> = { confirmed: 'Confirm', deferred: 'Put off', dismissed: 'Dismiss' };

/** ENG-609: when a finding put off comes back, chosen by the person putting it off: a date, sooner if it gets worse, or both. */
function PutOff({ forWhom, pending, error, onPut, onClose }: {
  forWhom: 'you' | 'organisation'; pending: boolean; error: unknown;
  onPut: (when: { until?: string; orWorse?: boolean }) => void; onClose: () => void;
}) {
  const [choice, setChoice] = useState<ComeBack>('month');
  const [date, setDate] = useState('');
  const [sooner, setSooner] = useState(true);
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const until = comeBackAt(choice, date);
  const ready = choice === 'worse' || until !== undefined;
  return (
    <Dialog open onClose={onClose} title={forWhom === 'you' ? 'Put it off for you' : 'Put it off for the organisation'} size="sm" busy={pending}
      description="It leaves What Silo found and Home until it comes back. A later scan of the same thing keeps it put off until then.">
      <form className={styles.stack} onSubmit={(e) => { e.preventDefault(); if (ready) onPut(choice === 'worse' ? { orWorse: true } : { until: until!, orWorse: sooner }); }}>
        <SelectField label="Bring it back" value={choice} onChange={(e) => setChoice(e.target.value as ComeBack)} options={COME_BACK.map((c) => ({ value: c.value, label: c.label }))} />
        {choice === 'date' ? <TextField label="On" type="date" required min={tomorrow} value={date} onChange={(e) => setDate(e.target.value)} /> : null}
        {choice !== 'worse' ? (
          <Checkbox label="Sooner, if it gets worse" hint="If what is at stake grows by more than a quarter." checked={sooner} onChange={(e) => setSooner(e.target.checked)} />
        ) : <p className={styles.muted}>It comes back only when what is at stake grows by more than a quarter.</p>}
        {error !== undefined ? <ErrorMessage error={error} /> : null}
        <FormActions><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" pending={pending} disabled={!ready}>Put it off</Button></FormActions>
      </form>
    </Dialog>
  );
}

/** What a finding computed, in words: the statistic, its value, against its threshold, over the population. */
export function statementOf(f: Pick<Finding, 'computation'>): string {
  const c = f.computation;
  return `${humanise(c.statistic)} ${formatNumber(c.value, 3)} ${c.comparison === 'ge' ? '≥' : '≤'} ${formatNumber(c.threshold, 3)}, over ${plural(c.population, 'object')}${c.sampleSize !== c.population ? ` (sample of ${formatNumber(c.sampleSize)})` : ''}`;
}

const titleOf = (f: Pick<Finding, 'detector' | 'objectIds' | 'objectTypeId'>, lookup: Lookup | undefined) =>
  `${humanise(f.detector)} on ${f.objectIds.length} ${lookup?.typeName(f.objectTypeId, f.objectIds.length !== 1) ?? 'objects'}`;

const coverageOf = (f: Pick<Finding, 'coverage'>) => {
  const c = f.coverage;
  const parts = [`${formatNumber(c.decided)} decided`, c.disputed > 0 ? `${formatNumber(c.disputed)} disputed` : '', c.empty > 0 ? `${formatNumber(c.empty)} empty` : '',
    c.unchecked > 0 ? `${formatNumber(c.unchecked)} not checked` : ''].filter(Boolean);
  return parts.join(', ');
};

const GRADE: Record<string, string> = {
  exact: 'Exact', strong: 'Strong', medium: 'Medium', weak: 'Weak', none: 'No match', transposed: 'Day and month swapped', year_month: 'Year and month',
  year: 'Year only', near: 'Near (a day or a year apart)', disagree: 'Disagree', missing: 'Not known', agree: 'Agree',
};
const HOW: Record<string, string> = { exact: 'the same', equivalent: 'the same name (a variant)', phonetic: 'sounds alike', spelling: 'spelt alike', initial: 'an initial' };

/** How much a field moved the odds: the likelihood ratio its grade carries, in words. */
function evidence(c: number | null): string {
  if (c === null) return 'No evidence';
  const ratio = Math.exp(c);
  return ratio >= 1 ? `${formatNumber(ratio, ratio < 10 ? 1 : 0)} times likelier a match` : `${formatNumber(1 / ratio, 1 / ratio < 10 ? 1 : 0)} times less likely`;
}

/**
 * Why a name screening finding was raised (D307): both parties as the reader may see them now,
 * the names part by part, each field's grade and how much it moved the odds. Read when opened.
 */
function ScreeningExplanation({ findingId }: { findingId: string }) {
  const why = useQuery('explainScreeningFinding', { params: { findingId } });
  return (
    <Section title="Why it matched" description="Worked out now from both records, as you may see them; kept nowhere.">
      <QueryView query={why} what="The explanation">
        {(x) => (
          <div className={styles.stack} data-grow-host="">
            <p className={styles.statement}>{formatNumber(x.probability * 100, 1)}% likely to be the listed party.</p>
            <DataTable label="Fields compared" dense rows={(['name', 'dob', 'country', 'identifier'] as const).map((k) => ({ k }))} rowKey={(r) => r.k} columns={[
              { id: 'f', header: 'Field', primary: true, cell: (r) => ({ name: 'Name', dob: 'Date of birth', country: 'Country', identifier: 'Identifier' })[r.k] },
              { id: 's', header: 'This record', cell: (r) => (r.k === 'name' ? x.names.subject : r.k === 'dob' ? (x.subject.dateOfBirth === null ? '—' : String(x.subject.dateOfBirth))
                : (r.k === 'country' ? x.subject.countries : x.subject.identifiers).join(', ') || '—') },
              { id: 'l', header: 'The list', cell: (r) => (r.k === 'name' ? x.names.listEntry : r.k === 'dob' ? (x.listEntry.dateOfBirth === null ? '—' : String(x.listEntry.dateOfBirth))
                : (r.k === 'country' ? x.listEntry.countries : x.listEntry.identifiers).join(', ') || '—') },
              { id: 'g', header: 'Grade', width: 'md', cell: (r) => GRADE[x.levels[r.k]] ?? x.levels[r.k] },
              { id: 'e', header: 'Evidence', width: 'md', cell: (r) => evidence(x.contributions[r.k]) },
            ]} />
            <DataTable label="The names, part by part" dense rows={[
              ...x.names.matches.map((m, i) => ({ key: `m${i}`, subject: m.subject, list: m.listEntry, how: HOW[m.how] ?? m.how })),
              ...x.names.unmatchedSubject.map((t, i) => ({ key: `s${i}`, subject: t, list: '—', how: 'only in this record' })),
              ...x.names.unmatchedListEntry.map((t, i) => ({ key: `l${i}`, subject: '—', list: t, how: 'only in the list' })),
            ]} rowKey={(r) => r.key} columns={[
              { id: 's', header: 'This record', primary: true, cell: (r) => r.subject },
              { id: 'l', header: 'The list', cell: (r) => r.list },
              { id: 'h', header: 'How', width: 'md', cell: (r) => r.how },
            ]} />
            {x.listEntry.names.length > 1 ? <p className={styles.muted}>The list holds it as {x.listEntry.names.join('; ')}.</p> : null}
            <p className={styles.row}><Link href={objectHref({ objectTypeId: x.listEntry.objectTypeId, objectId: x.listEntry.objectId }) as never}>Open the list entry</Link></p>
          </div>
        )}
      </QueryView>
    </Section>
  );
}

const CLAUSE_KIND: Record<'matched' | 'changed' | 'missing' | 'added', { label: string; tone: Tone }> = {
  matched: { label: 'As the library', tone: 'ok' }, changed: { label: 'Changed', tone: 'warn' }, missing: { label: 'Missing', tone: 'danger' }, added: { label: 'Added', tone: 'info' },
};

/**
 * Why a clause comparison finding was raised (D314): the document read now as the reader may open
 * it, compared again with its library, each clause with the standard's words removed and the
 * contract's added. Kept nowhere; a reader who may not open the document is told so.
 */
export function ClauseExplanation({ findingId }: { findingId: string }) {
  const why = useQuery('explainClauseFinding', { params: { findingId } });
  const [all, setAll] = useState(false);
  return (
    <Section title="Clause by clause" description="The document read now, as you may open it, against its clause library; kept nowhere.">
      <QueryView query={why} what="The comparison">
        {(x) => {
          const shown = all ? x.results : x.results.filter((r) => r.kind !== 'matched');
          return (
            <div className={styles.stack} data-grow-host="">
              <p className={styles.muted}>
                {x.document.name} against {x.library.name} ({x.library.documentKind}), version {x.library.version}
                {x.library.current ? '' : ': the library was saved again since this finding was raised'}.
              </p>
              <Checkbox label="Show the clauses that keep to the library too" checked={all} onChange={(e) => setAll(e.target.checked)} />
              <ol className={styles.clauses}>
                {shown.map((r, i) => (
                  <li key={i} className={styles.clause}>
                    <p className={styles.row}>
                      <Badge tone={CLAUSE_KIND[r.kind].tone}>{CLAUSE_KIND[r.kind].label}</Badge>
                      <strong>{r.number !== null ? `${r.number} ` : ''}{r.heading || r.title || 'A clause'}</strong>
                      {r.title !== null && r.heading !== null && r.heading !== '' && r.heading !== r.title ? <span className={styles.muted}>as the library's {r.title}</span> : null}
                      {r.page !== null ? <span className={styles.muted}>{r.page}</span> : null}
                      {r.similarity !== null && r.kind === 'changed' ? <span className={styles.muted}>{formatNumber(r.similarity * 100, 1)}% alike</span> : null}
                    </p>
                    {r.kind === 'missing' ? <p className={styles.clauseText}>{r.standardText}</p> : null}
                    {r.kind === 'added' ? <p className={styles.clauseText}>{r.text}</p> : null}
                    {r.kind === 'changed' && r.diff === null ? <p className={styles.muted}>Too long to compare word by word.</p> : null}
                    {r.kind === 'changed' && r.diff !== null ? (
                      <p className={styles.clauseText}>
                        {r.diff.map((d, j) => (d.op === 'same' ? <span key={j}>{d.text}</span>
                          : d.op === 'removed' ? <del key={j} className={styles.removed}>{d.text}</del>
                            : <ins key={j} className={styles.added}>{d.text}</ins>)).flatMap((node, j, list) => (j < list.length - 1 ? [node, ' '] : [node]))}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ol>
            </div>
          );
        }}
      </QueryView>
    </Section>
  );
}

function FindingDetail({ findingId, onClose }: { findingId: string; onClose: () => void }) {
  const workspace = useWorkspace();
  const say = useToast();
  const { lookup } = useVocabulary();
  const finding = useQuery('readRecognitionFinding', { params: { findingId }, query: {} });
  const run = useQuery('readRecognitionRun', finding.data === undefined ? null : { params: { runId: finding.data.runId } });
  // Their own decision (their own model): theirs alone, never counted for the organisation.
  const mine = useMutation('recordMyFindingDecision', { invalidates: ['listRecognitionFindings', 'readRecognitionFinding', 'listObjectFindings', 'listScanFindings'] });
  const undo = useMutation('removeMyFindingDecision', { invalidates: ['listRecognitionFindings', 'readRecognitionFinding', 'listObjectFindings', 'listScanFindings'] });
  const org = useMutation('dispositionRecognitionFinding', { invalidates: ['listRecognitionFindings', 'readRecognitionFinding', 'listScanFindings'] });
  const people = useDirectory();
  // ENG-609: putting it off asks when it comes back.
  const [puttingOff, setPuttingOff] = useState<'you' | 'organisation' | undefined>();
  // D414/D416: a scan finding said in words, watched by a Cron, and asked about with a question of its own.
  const scanned = useQuery('listScanFindings', { query: { limit: 100 } }, { staleMs: 120_000 });
  const scan = scanned.data?.findings.find((x) => x.findingId === findingId);
  const detectors = useQuery('listRecognitionDetectors', scan === undefined ? null : {}, { staleMs: 600_000 });
  const watch = useMutation('createCron', { invalidates: ['listCrons'] });
  // D416, ENG-561: the fix is built by the AI engineer, as a use case in the organisation's engagement, each piece a proposal a
  // person decides; it is followed here, from the finding's next step.
  const { reader, engagementId, canRead } = useFixReader(scan !== undefined);
  const fixes = useFindingFixes(scan === undefined ? undefined : [scan], canRead);
  const startWatching = async (f: Finding) => {
    const detectorId = detectors.data?.detectors.find((d) => d.key === f.detector)?.id;
    if (detectorId === undefined || scan === undefined) return;
    const out = await watch.run({ body: {
      name: `Watch: ${scanSubject(scan)}, ${scan.detectorName.toLowerCase()}`.slice(0, 200), trigger: { schedule: '0 7 * * *' },
      condition: { kind: 'finding', operator: 'raised', detectorId, objectTypeId: f.objectTypeId }, actions: [{ kind: 'notify', recipients: [] }],
    } });
    if (out.ok) say('Watched: each morning Silo looks again, and tells you on Home while it is still found');
  };
  return (
    <Dialog open onClose={onClose} drawer title={finding.data === undefined ? 'Finding' : titleOf(finding.data, lookup)} description="A computed fact about your data: never a judgement.">
      <QueryView query={finding} what="The finding">
        {(f) => {
          const type = lookup?.types.get(f.objectTypeId);
          return (
            <div className={styles.stack} data-grow-host="">
              <p className={styles.statement}>{scan !== undefined ? scanSentence(scan) : statementOf(f)}</p>
              {scan !== undefined ? <p className={styles.muted}>{scanStake(scan) === undefined ? '' : `${scanStake(scan)!.replace(/^./, (c) => c.toUpperCase())}. `}Found by Silo&rsquo;s scan from what it understood of your systems.</p> : null}
              {!f.current ? <Banner tone="info">A later run no longer raised it{f.supersededAt !== null ? <>, <Time value={f.supersededAt} /></> : null}.</Banner> : null}
              {f.returned.map((r) => (
                <Banner key={`${r.forYou}`} tone="warn" title="Back again">{backSentence(r, people.nameOf, { atStake: scan !== undefined && scan.figures['atStake'] != null, currency: scan?.currency ?? null })}</Banner>
              ))}
              {scan !== undefined ? (
                <FindingNextStep findingId={f.id} scan={scan} fix={fixes.get(f.id)} reader={reader} engagementId={engagementId}
                  onAsk={() => workspace.askAboutPage(scanQuestion(scan))} watching={watch.data !== undefined}
                  onWatch={detectors.data === undefined || watch.blocked !== undefined ? undefined : () => void startWatching(f)} />
              ) : null}
              <Panel>
                <Properties items={[
                  ['Detector', `${humanise(f.detector)} (version ${f.detectorVersion})`],
                  ['Score', formatNumber(f.score, 3)],
                  ['Computed on', coverageOf(f)],
                  ['Properties examined', f.properties.map((p) => type?.properties.find((x) => x.apiName === p)?.displayName ?? humanise(p)).join(', ') || '—'],
                  ['Systems', plural(f.connectionIds.length, 'connection')],
                  ['Raised', <Time key="r" value={f.raisedAt} />],
                  ['Run', run.data === undefined ? '…' : `${humanise(run.data.state)}${run.data.populationCount !== null ? `, ${plural(run.data.populationCount, 'object')}` : ''}`],
                  f.markingIds.length > 0 ? ['Markings', plural(f.markingIds.length, 'marking')] : null,
                ]} />
              </Panel>
              {f.usefulness !== null ? <p className={styles.muted}>{f.usefulness.statement}</p> : null}
              {f.detector === 'name_screening' ? <ScreeningExplanation findingId={f.id} /> : null}
              {f.detector === 'clause_comparison' ? <ClauseExplanation findingId={f.id} /> : null}
              <Section title="For you" description="Only you see your decision: a finding you dismiss is hidden from you, and still counts for Crons and for everyone else.">
                <div className={styles.row}>
                  {f.yourDisposition !== null ? <Badge tone={DISPOSITION[f.yourDisposition].tone}>{DISPOSITION[f.yourDisposition].label}</Badge> : <span className={styles.muted}>Not decided</span>}
                  {f.yourDisposition !== null && holdsWords(f.yourDisposition, f.yourDecided) !== undefined ? <span className={styles.muted}>{holdsWords(f.yourDisposition, f.yourDecided)}</span> : null}
                  {(['confirmed', 'deferred', 'dismissed'] as const).map((d) => (
                    <Button key={d} size="sm" disabled={f.yourDisposition === d && d !== 'deferred'} blocked={mine.blocked} pending={mine.pending}
                      onClick={() => (d === 'deferred' ? setPuttingOff('you')
                        : void mine.run({ params: { findingId: f.id }, body: { disposition: d } }).then((r) => r.ok && say(`${DISPOSITION[d].label} for you: only you see this`)))}>
                      {DECIDE[d]}
                    </Button>
                  ))}
                  {f.yourDisposition !== null ? (
                    <Button size="sm" variant="ghost" pending={undo.pending}
                      onClick={() => void undo.run({ params: { findingId: f.id } }).then((r) => r.ok && say('Your decision is removed'))}>Undo</Button>
                  ) : null}
                </div>
                {mine.error !== undefined ? <ErrorMessage error={mine.error} /> : null}
                {undo.error !== undefined ? <ErrorMessage error={undo.error} /> : null}
              </Section>
              <Section title="For the organisation" description="Counts toward the detector's threshold for everyone.">
                <div className={styles.row}>
                  {f.orgDisposition !== null ? <Badge tone={DISPOSITION[f.orgDisposition].tone}>{DISPOSITION[f.orgDisposition].label}</Badge> : <span className={styles.muted}>Not decided</span>}
                  {f.orgDecided !== null && f.orgDisposition !== null ? (
                    <span className={styles.muted}>
                      by {people.nameOf(f.orgDecided.by)}, <Time value={f.orgDecided.at} />{f.orgDecided.carried ? ', kept from an earlier scan' : ''}
                      {holdsWords(f.orgDisposition, f.orgDecided) !== undefined ? `; ${holdsWords(f.orgDisposition, f.orgDecided)}` : ''}
                    </span>
                  ) : null}
                  {(['confirmed', 'deferred', 'dismissed'] as const).map((d) => (
                    <Button key={d} size="sm" disabled={f.orgDisposition === d && d !== 'deferred'} blocked={org.blocked} pending={org.pending}
                      onClick={() => (d === 'deferred' ? setPuttingOff('organisation') : void org.run({ params: { findingId: f.id }, body: { disposition: d, version: f.version } }).then((r) => {
                        if (r.ok) say(r.data.tuned === null ? `${DISPOSITION[d].label} for the organisation` : `${DISPOSITION[d].label}: the threshold moved from ${formatNumber(r.data.tuned.from, 3)} to ${formatNumber(r.data.tuned.to, 3)}`);
                      }))}>
                      {DECIDE[d]}
                    </Button>
                  ))}
                </div>
                {puttingOff !== undefined ? (
                  <PutOff forWhom={puttingOff} pending={puttingOff === 'you' ? mine.pending : org.pending} error={puttingOff === 'you' ? mine.error : org.error}
                    onClose={() => setPuttingOff(undefined)}
                    onPut={(when) => {
                      const said = (until: string | null | undefined) => `Put off ${putOffWords({ deferUntil: until ?? null, orWorse: when.orWorse === true })}`;
                      if (puttingOff === 'you') {
                        void mine.run({ params: { findingId: f.id }, body: { disposition: 'deferred', ...when } }).then((r) => {
                          if (r.ok) { setPuttingOff(undefined); say(`${said(r.data.deferUntil)}, for you`); }
                        });
                      } else {
                        void org.run({ params: { findingId: f.id }, body: { disposition: 'deferred', version: f.version, ...when } }).then((r) => {
                          if (r.ok) { setPuttingOff(undefined); say(`${said(r.data.finding.orgDecided?.deferUntil)}, for the organisation`); }
                        });
                      }
                    }} />
                ) : null}
                {org.error !== undefined ? <ErrorMessage error={org.error} onRetry={finding.refetch} /> : null}
              </Section>
              <Section title={`The ${plural(f.objectIds.length, 'object')}`}>
                <ul className={styles.plainList}>
                  {f.objectIds.slice(0, 25).map((id, i) => (
                    <li key={id}><Link href={objectHref({ objectTypeId: f.objectTypeId, objectId: id }) as never}>{type?.displayName ?? 'Object'} {i + 1}</Link></li>
                  ))}
                </ul>
                {f.objectIds.length > 25 ? <p className={styles.muted}>And {formatNumber(f.objectIds.length - 25)} more.</p> : null}
              </Section>
              {f.links.length > 0 ? (
                <Section title="Findings that occur with it">
                  <ul className={styles.plainList}>
                    {f.links.map((l) => <li key={l.findingId}><Link href={findingHref(l.findingId) as never}>A finding sharing {plural(l.sharedObjects, 'object')}</Link></li>)}
                  </ul>
                </Section>
              ) : null}
              <Section title={scan !== undefined ? 'Other ways on' : 'From here'}>
                <div className={styles.row}>
                  <Button icon="ask" onClick={() => workspace.askAboutPage(scan === undefined ? 'Explain this finding' : scanQuestion(scan))}>Ask about it</Button>
                  {scan !== undefined ? (
                    <Button blocked={watch.blocked ?? (detectors.data === undefined ? 'Reading the detectors' : undefined)} pending={watch.pending}
                      disabled={watch.data !== undefined} onClick={() => void startWatching(f)}>{watch.data !== undefined ? 'Watched' : 'Watch it'}</Button>
                  ) : null}
                  <Link href={hrefWith('/simulations/list/', { new: 1, finding: f.id }) as never}>Open a simulation on its objects</Link>
                  <Link href={objectHref({ objectTypeId: f.objectTypeId, objectId: f.objectIds[0] ?? '' }) as never}>Propose an Action from its first object</Link>
                </div>
                {watch.error !== undefined ? <ErrorMessage error={watch.error} /> : null}
              </Section>
            </div>
          );
        }}
      </QueryView>
    </Dialog>
  );
}

function FindingsList() {
  const { lookup } = useVocabulary();
  const [params, set] = useParams();
  const type = params.get('type') ?? '';
  const detector = params.get('detector') ?? '';
  const [superseded, setSuperseded] = useState(false);
  // Their own dismissals are hidden from them, unless they ask to see them (to change their mind).
  const [dismissed, setDismissed] = useState(false);
  // Their own model, stage 4: findings on the types they use most come first (newest first within each), saying so: put
  // first by the server across every finding, not only within the newest read.
  const { learning } = useLearning();
  const usedTypes = useMemo(() => learnedOf(learning, 'object_type'), [learning]);
  const firstTypeIds = type === '' && usedTypes.length > 0 ? usedTypes.slice(0, 20).map((u) => u.elementId).join(',') : undefined;
  const findings = useQuery('listRecognitionFindings', {
    query: { ...(type === '' ? {} : { objectTypeId: type }), ...(detector === '' ? {} : { detector }), includeSuperseded: superseded ? 'true' : 'false',
      includeDismissedByYou: dismissed ? 'true' : 'false', limit: 200, ...(firstTypeIds === undefined ? {} : { firstTypeIds }) },
  }, { keepPrevious: true });
  const rank = useMutation('rankRecognitionFindings', { refresh: false });
  const [ranked, setRanked] = useState<Map<string, { position: number; citation: string }> | undefined>(undefined);
  const detectors = useMemo(() => [...new Set(findings.data?.findings.map((f) => f.detector) ?? [])].sort(), [findings.data]);
  const rows = useMemo(() => {
    const list = findings.data?.findings ?? [];
    if (ranked === undefined) return firstByGroup(list, (f) => f.objectTypeId, usedTypes);
    return [...list].sort((a, b) => (ranked.get(a.id)?.position ?? 1e9) - (ranked.get(b.id)?.position ?? 1e9));
  }, [findings.data, ranked, usedTypes]);
  const firstOn = ranked === undefined && type === '' ? usedTypes.filter((u) => rows.some((f) => f.objectTypeId === u.elementId)) : [];

  return (
    <div className={styles.stack} data-grow-host="">
      <Toolbar end={(
        <Button icon="sparkle" blocked={rank.blocked} pending={rank.pending} onClick={() => void rank.run({ body: { ...(type === '' ? {} : { objectTypeId: type }), limit: 50 } }).then((r) => {
          if (r.ok) setRanked(new Map(r.data.ranked.map((x) => [x.findingId, { position: x.position, citation: x.citation }])));
        })}>Rank with AI</Button>
      )}>
        <div className={styles.filters}>
          <SelectField label="Object type" value={type} onChange={(e) => set({ type: e.target.value })} placeholder="Every type"
            options={(lookup === undefined ? [] : [...lookup.types.values()]).map((t) => ({ value: t.id, label: t.pluralName }))} />
          <SelectField label="Detector" value={detector} onChange={(e) => set({ detector: e.target.value })} placeholder="Every detector"
            options={detectors.map((d) => ({ value: d, label: humanise(d) }))} />
          <Checkbox label="Include superseded" checked={superseded} onChange={(e) => setSuperseded(e.target.checked)} />
          <Checkbox label="Include ones you dismissed" checked={dismissed} onChange={(e) => setDismissed(e.target.checked)} />
        </div>
      </Toolbar>
      {rank.error !== undefined ? <ErrorMessage error={rank.error} /> : null}
      {ranked !== undefined ? <Banner tone="info" action={<Button size="sm" variant="ghost" onClick={() => setRanked(undefined)}>Back to score order</Button>}>Ordered by the AI ranking; each ranked finding says why.</Banner> : null}
      {firstOn.length > 0 ? (
        <p className={styles.muted}>
          Findings on {firstOn.map((u) => lookup?.typeName(u.elementId, true) ?? u.name ?? 'a type').join(', ')} come first, because you use {firstOn.length === 1 ? 'it' : 'them'} most.{' '}
          <Link href={'/account/model/' as never}>Change this</Link>
        </p>
      ) : null}
      <QueryView query={findings} what="Findings" isEmpty={(d) => d.findings.length === 0}
        empty={<Tutorial of="explorer.findings" icon="sparkle" title="No findings">Silo raises findings as its detectors run over the types set up for them (Organisation model › More › Detectors).</Tutorial>}>
        {(d) => (
          <>
            <DataTable label="Findings" rows={rows} rowKey={(f) => f.id} rowHref={(f) => findingHref(f.id)} columns={[
              ...(ranked !== undefined ? [{ id: 'rank', header: 'Rank', width: 'xs' as const, cell: (f: typeof rows[number]) => String(ranked.get(f.id)?.position ?? '—') }] : []),
              { id: 'finding', header: 'Finding', primary: true, cell: (f) => titleOf(f, lookup) },
              { id: 'statement', header: ranked !== undefined ? 'Why' : 'What it computed', cell: (f) => <span className={styles.muted}>{ranked?.get(f.id)?.citation ?? statementOf(f)}</span> },
              { id: 'score', header: 'Score', width: 'xs', align: 'end', sortValue: (f) => f.score, cell: (f) => <span className={styles.score}>{formatNumber(f.score, 2)}</span> },
              { id: 'yours', header: 'Yours', width: 'sm', cell: (f) => (f.yourDisposition === null ? '—' : <Badge tone={DISPOSITION[f.yourDisposition].tone}>{DISPOSITION[f.yourDisposition].label}</Badge>) },
              { id: 'org', header: 'Organisation', width: 'sm', cell: (f) => (f.orgDisposition === null ? '—' : <Badge tone={DISPOSITION[f.orgDisposition].tone}>{DISPOSITION[f.orgDisposition].label}</Badge>) },
              { id: 'raised', header: 'Raised', width: 'sm', sortValue: (f) => f.raisedAt, cell: (f) => <Time value={f.raisedAt} /> },
            ]} />
            {d.withheld > 0 || d.silenced > 0 ? (
              <p className={styles.muted}>
                {d.withheld > 0 ? `${plural(d.withheld, 'finding')} you may not see. ` : ''}
                {d.silenced > 0 ? `${plural(d.silenced, 'finding')} you dismissed, not shown: choose Include ones you dismissed to see them.` : ''}
              </p>
            ) : null}
          </>
        )}
      </QueryView>
    </div>
  );
}

function Outcomes() {
  const { lookup } = useVocabulary();
  const people = useDirectory();
  const [type, setType] = useState('');
  const [property, setProperty] = useState('');
  const outcomes = useQuery('listRecognitionOutcomes', { query: type === '' ? {} : { objectTypeId: type } });
  const designate = useMutation('designateRecognitionOutcome', { invalidates: ['listRecognitionOutcomes'] });
  const revoke = useAction('revokeRecognitionOutcome', { failures: 'toast', said: 'Revoked',  invalidates: ['listRecognitionOutcomes'] });
  const chosen = type === '' ? undefined : lookup?.types.get(type);
  return (
    <div className={styles.stack} data-grow-host="">
      <p className={styles.muted}>An outcome is what the organisation cares about (a property, or a detector's findings) on a type. Associations say which findings occur with it.</p>
      <Panel>
        <form className={styles.filters} onSubmit={(e) => {
          e.preventDefault();
          if (type === '' || property === '') return;
          void designate.run({ body: { objectTypeId: type, property } }).then((r) => r.ok && setProperty(''));
        }}>
          <SelectField label="Object type" value={type} onChange={(e) => {
            setType(e.target.value);
            setProperty('');
          }} placeholder="Choose a type…" options={(lookup === undefined ? [] : [...lookup.types.values()]).map((t) => ({ value: t.id, label: t.displayName }))} />
          <SelectField label="Property" value={property} onChange={(e) => setProperty(e.target.value)} placeholder="Choose a property…" disabled={chosen === undefined}
            options={(chosen?.properties ?? []).map((p) => ({ value: p.apiName, label: p.displayName }))} />
          <Button type="submit" variant="primary" pending={designate.pending} blocked={designate.blocked} disabled={type === '' || property === ''}>Designate as an outcome</Button>
        </form>
        {designate.error !== undefined ? <ErrorMessage error={designate.error} /> : null}
      </Panel>
      <QueryView query={outcomes} what="Outcomes" isEmpty={(d) => d.outcomes.length === 0} empty={<EmptyNote>No outcomes designated{type === '' ? '' : ' on this type'}.</EmptyNote>}>
        {(d) => (
          <DataTable label="Outcomes" rows={d.outcomes} rowKey={(o) => o.id} columns={[
            { id: 'type', header: 'Type', cell: (o) => lookup?.typeName(o.objectTypeId) ?? '' },
            { id: 'what', header: 'Outcome', primary: true, cell: (o) => (o.property !== null ? (lookup?.types.get(o.objectTypeId)?.properties.find((p) => p.apiName === o.property)?.displayName ?? humanise(o.property)) : humanise(o.detector ?? '')) },
            { id: 'by', header: 'Designated by', cell: (o) => <>{people.nameOf(o.designatedBy)}, <Time value={o.designatedAt} /></> },
            { id: 'revoke', header: <span className="visually-hidden">Revoke</span>, align: 'end', cell: (o) => (
              <Button size="sm" variant="ghost" blocked={revoke.blocked} onClick={() => void revoke.run({ params: { outcomeId: o.id } })}>Revoke</Button>
            ) },
          ]} />
        )}
      </QueryView>
      {revoke.error !== undefined ? <ErrorMessage error={revoke.error} /> : null}
    </div>
  );
}

function Associations() {
  const { lookup } = useVocabulary();
  const [type, setType] = useState('');
  const associations = useQuery('listRecognitionAssociations', { query: type === '' ? {} : { objectTypeId: type } });
  // Background work (4 Dec 2026): computed after the request returns; the list is read again once it is done.
  const compute = useMutation('startRecognitionAssociations', { invalidates: ['listMyBackgroundJobs'] });
  const job = useJobFor('recognition_associations');
  const { cache } = useData();
  const refresh = useCallback(() => cache.invalidate((n) => n === 'listRecognitionAssociations'), [cache]);
  useWhenDone(job, refresh);
  const working = job !== undefined && isActive(job);
  const say = useToast();
  return (
    <div className={styles.stack} data-grow-host="">
      <Toolbar end={(
        <Button icon="refresh" pending={compute.pending || working} blocked={compute.blocked}
          onClick={() => void compute.run({}).then((r) => r.ok && say('Computing them again: the list updates when it is done'))}>Compute again</Button>
      )}>
        <div className={styles.filters}>
          <SelectField label="Object type" value={type} onChange={(e) => setType(e.target.value)} placeholder="Every type"
            options={(lookup === undefined ? [] : [...lookup.types.values()]).map((t) => ({ value: t.id, label: t.pluralName }))} />
        </div>
      </Toolbar>
      {compute.error !== undefined ? <ErrorMessage error={compute.error} /> : null}
      {working ? <p className={styles.muted} role="status">Computing them again. You can leave this page: Silo carries on, and tells you when it is done.</p> : null}
      {job?.status === 'failed' || job?.status === 'interrupted' ? <p className={styles.muted} role="status">They could not be computed: {job.failureMessage ?? 'something went wrong'}.</p> : null}
      <QueryView query={associations} what="Associations" isEmpty={(d) => d.associations.length === 0}
        empty={<EmptyState icon="link" title="No associations yet">Designate outcomes, then compute: Silo states which findings occur with them, how often, and in which order.</EmptyState>}>
        {(d) => (
          <>
            {d.computation !== null ? <p className={styles.muted}>Computed <Time value={d.computation.computedAt} />.</p> : null}
            <DataTable label="Associations" rows={d.associations} rowKey={(a) => a.id} columns={[
              { id: 'statement', header: 'What occurs together', primary: true, cell: (a) => a.statement },
              { id: 'together', header: 'Together', width: 'sm', align: 'end', sortValue: (a) => a.coOccurrence, cell: (a) => `${formatNumber(a.coOccurrence)} of ${formatNumber(a.sampleSize)}` },
              { id: 'relation', header: 'How', width: 'md', cell: (a) => (a.relation === 'linked_through' ? 'Through a link' : 'On the same objects') },
            ]} />
            {d.withheld > 0 ? <p className={styles.muted}>{plural(d.withheld, 'association')} you may not see.</p> : null}
          </>
        )}
      </QueryView>
    </div>
  );
}

function Investigate({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { lookup } = useVocabulary();
  const [type, setType] = useState('');
  const [question, setQuestion] = useState<'anomalies' | 'clusters' | 'contradictions' | 'gaps'>('anomalies');
  const investigate = useMutation('investigateRecognition', { refresh: false });
  const result = investigate.data;
  return (
    <Dialog open={open} onClose={onClose} title="Investigate a type" description="What stands out about a type, stated in fixed language: it never asserts wrongdoing; a person decides." size="lg" busy={investigate.pending}>
      <div className={styles.stack} data-grow-host="">
        <form className={styles.filters} onSubmit={(e) => {
          e.preventDefault();
          if (type !== '') void investigate.run({ body: { question, objectTypeId: type } });
        }}>
          <SelectField label="Object type" value={type} onChange={(e) => setType(e.target.value)} placeholder="Choose a type…"
            options={(lookup === undefined ? [] : [...lookup.types.values()]).map((t) => ({ value: t.id, label: t.pluralName }))} />
          <SelectField label="Look for" value={question} onChange={(e) => setQuestion(e.target.value as typeof question)} options={[
            { value: 'anomalies', label: 'Anomalies' }, { value: 'clusters', label: 'Clusters' }, { value: 'contradictions', label: 'Contradictions' }, { value: 'gaps', label: 'Gaps' },
          ]} />
          <Button type="submit" variant="primary" pending={investigate.pending} blocked={investigate.blocked} disabled={type === ''}>Investigate</Button>
        </form>
        {investigate.error !== undefined ? <ErrorMessage error={investigate.error} /> : null}
        {result !== undefined ? (
          <>
            {result.incomplete !== null ? <Banner tone="warn">Incomplete: {humanise(result.incomplete.reason)}.</Banner> : null}
            <p className={styles.muted}>
              {result.population === null ? '' : `Over ${plural(result.population, 'object')}. `}
              History {result.history === 'held' ? `is held for ${result.capturedProperties.length} properties` : result.history === 'not_held' ? 'is not held: capture its properties to see change over time' : 'could not be read'}.
            </p>
            <Section title="Now">
              {result.current.length === 0 ? <p className={styles.muted}>Nothing stands out.</p> : <ul className={styles.plainList}>{result.current.map((c, i) => <li key={i}>{c.statement}</li>)}</ul>}
            </Section>
            {result.historical.length > 0 ? <Section title="Over time"><ul className={styles.plainList}>{result.historical.map((c, i) => <li key={i}>{c.statement}</li>)}</ul></Section> : null}
            {result.requiresCapture.length > 0 ? <p className={styles.muted}>More can be said once {result.requiresCapture.join(', ')} {result.requiresCapture.length === 1 ? 'is' : 'are'} captured (Siloes › Capture).</p> : null}
          </>
        ) : null}
        <FormActions><Button onClick={onClose}>Done</Button></FormActions>
      </div>
    </Dialog>
  );
}

const TABS: TabDef<'found' | 'findings' | 'outcomes' | 'associations'>[] = [
  { id: 'found', label: 'What Silo found' }, { id: 'findings', label: 'Every finding' }, { id: 'outcomes', label: 'Outcomes' }, { id: 'associations', label: 'Occurring together' },
];

/** ENG-778: no check is switched on yet. Someone who may set them up starts them here; anyone else is told who may. */
function NoChecksYet() {
  const say = useToast();
  const scan = useMutation('startRecognitionScan', { invalidates: ['listMyBackgroundJobs', 'listScanFindings'] });
  const { index, superAdmins } = useHeldPermissions();
  const may = index.get('recognition.configure')?.held === true && scan.blocked === undefined;
  const ask = superAdmins.length > 0 ? `an Admin or ${superAdmins.slice(0, 2).join(' or ')}` : 'an Admin or a super admin';
  return (
    <EmptyState icon="sparkle" title="No checks are on yet"
      action={may ? <Button variant="primary" pending={scan.pending} onClick={async () => {
        const r = await scan.run({});
        if (r.ok) say('Silo is setting its checks up and running them: what it finds shows here, and you are told when it is done');
      }}>Look for problems</Button> : undefined}>
      {may
        ? 'Silo sets its checks up itself from what it understands of your systems (work running late, prices creeping up, failures, overdue records, single sources), then runs them. Nothing has been checked yet, so an empty list says nothing.'
        : `Nothing has been checked yet, so an empty list says nothing. Silo sets its checks up from what it understands of your systems once ${ask} asks it to, and then they run on their own.`}
      {scan.error !== undefined ? <ErrorMessage error={scan.error} /> : null}
    </EmptyState>
  );
}

/**
 * What Silo's scan found (D414; the production UI, 3 Dec: findings in words first, the table for those who analyse them):
 * each finding as one sentence about what it names, what is at stake, and the ways on: open it, or ask about it.
 */
function FoundList() {
  const found = useQuery('listScanFindings', { query: { limit: 100 } }, { keepPrevious: true, staleMs: 60_000 });
  // ENG-561: each says its next step: have it fixed, answer what the fix asks, decide it, or fixed.
  const { reader, canRead } = useFixReader(true);
  const fixes = useFindingFixes(found.data?.findings, canRead);
  // ENG-770: with no system live, an empty list is not an all-clear: there is nothing to look at yet.
  const connections = useQuery('listConnections', { query: { limit: 100 } }, { staleMs: 60_000 });
  const live = connections.data === undefined || connections.data.connections.some((c) => c.status === 'active');
  return (
    <QueryView query={found} what="What Silo found" isEmpty={(d) => d.findings.length === 0}
      empty={live && found.data !== undefined && found.data.checksOn === 0
        // ENG-778: no check is on, so an empty list says nothing about the systems: say so, and who turns them on.
        ? <NoChecksYet />
        : live
        ? <EmptyState icon="sparkle" title="Nothing found going wrong">Silo's scan looks for work running late, prices creeping up, failures, overdue records and single sources. Nothing stands out now.</EmptyState>
        : <EmptyState icon="plug" title="Nothing to look at yet" action={<LinkButton variant="primary" href="/connect/connections/?new=1">Connect a system</LinkButton>}>
          None of the systems you can see is live yet, so Silo has nothing to scan. Once one is, Silo looks for work running late, prices creeping up, failures, overdue records and single sources.
        </EmptyState>}>
      {(d) => (
        <>
          <ul className={styles.found} aria-label="What Silo found">
            {d.findings.map((f) => {
              const stake = scanStake(f);
              const step = nextStepOf(fixes.get(f.findingId), reader);
              return (
                <li key={f.findingId} className={styles.foundRow}>
                  <span className={styles.foundText}>
                    <Link href={findingHref(f.findingId) as never} className={styles.foundSentence}>{scanSentence(f)}</Link>
                    <span className={styles.muted}>{f.detectorName}{stake === undefined ? '' : ` · ${stake}`} · <Time value={f.raisedAt} />
                      {backShort(f.returned) !== undefined ? <> <Badge tone="warn">{backShort(f.returned)}</Badge></> : null}</span>
                  </span>
                  {step.kind !== 'ask' ? <NextStepLink step={step} href={findingHref(f.findingId)} /> : null}
                  <Link href={hrefWith('/ask/threads/', { new: 1, q: scanQuestion(f) }) as never} className={styles.foundAsk}>Ask about it</Link>
                </li>
              );
            })}
          </ul>
          {d.withheld > 0 ? <p className={styles.muted}>{plural(d.withheld, 'finding')} you may not see.</p> : null}
        </>
      )}
    </QueryView>
  );
}

export function Findings() {
  const [params, set] = useParams();
  const [tab, setTab] = useTab(TABS);
  const [investigating, setInvestigating] = useState(false);
  const findingId = params.get('finding') ?? undefined;
  const blockedOf = usePermits();
  usePageContext({ scope: { kind: 'page', page: 'explorer' }, scopeLabel: 'Findings' });
  return (
    <Page title="Findings" description="What Silo found going wrong in your systems, ranked by what matters. Each is a fact Silo worked out; you decide what it means."
      meta={<span>Decide for yourself, or for the organisation: only a decision for the organisation changes what others see</span>}
      actions={<Button icon="search" blocked={blockedOf('investigateRecognition')} onClick={() => setInvestigating(true)}>Investigate a type</Button>}>
      <Tabs label="Findings" tabs={TABS} current={tab} onChange={setTab} />
      <TabPanel id={tab}>
        {tab === 'found' ? <FoundList /> : tab === 'findings' ? <FindingsList /> : tab === 'outcomes' ? <Outcomes /> : <Associations />}
      </TabPanel>
      {findingId !== undefined ? <FindingDetail key={findingId} findingId={findingId} onClose={() => set({ finding: undefined })} /> : null}
      <Investigate open={investigating} onClose={() => setInvestigating(false)} />
    </Page>
  );
}
