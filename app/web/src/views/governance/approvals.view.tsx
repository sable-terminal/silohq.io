'use client';

// Approvals (spec 44): what waits for a person's decision: a governed change, a Silo purge, a
// receipt purge, a declassification or a discovery scan. Each opens to the thing itself (the
// change's diff, the scan's document, the declassification's preview) and the approver's
// decision quotes the hash of exactly what they read (D264), so a subject that changed after
// they looked is refused rather than approved unseen. A chain shows its conditions and every
// step: who may approve, who did, in order where it is sequential.

import Link from 'next/link';
import { useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge, Status } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { Checkbox, FormActions, TextArea } from '../../components/field.component.tsx';
import { Page, Panel, Properties, Section, Toolbar } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyState, ErrorMessage, Loading } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { useConnectionNames } from '../../hooks/connections.hook.ts';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { usePageContext, useWorkspace } from '../../shell/context.shell.tsx';
import { formatNumber, humanise, plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { ChangePreview } from './changes.view.tsx';
import { UndoConfirm } from './undo.view.tsx';
import { ClauseExplanation, statementOf } from '../explorer/findings.view.tsx';
import { findingHref } from '../../navigation/links.navigation.ts';
import styles from './governance.view.module.css';
import { Tutorial } from '../tutorial.view.tsx';

type Chain = Output<'getApprovalChain'>;

const SUBJECT: Record<Chain['subjectKind'], string> = {
  mutation: 'A change', purge: 'A Silo purge', receipt_purge: 'A receipt purge', declassification: 'A declassification', discovery_scan: 'A discovery scan',
};
const STATUS: Record<Chain['status'], { label: string; tone: 'ok' | 'warn' | 'danger' | 'neutral' }> = {
  pending: { label: 'Waiting', tone: 'warn' }, approved: { label: 'Approved', tone: 'ok' }, rejected: { label: 'Rejected', tone: 'danger' }, expired: { label: 'Expired', tone: 'neutral' },
};
const STANDING_FALLBACK: Record<NonNullable<Chain['standingFallback']>, string> = {
  needs_more_approvers: 'the policies ask for more than one approver', authoriser_inactive: 'the person who gave it is no longer an active member',
  needs_qualification: 'the policies ask for an administrator or clearance only a person can show',
};

const QUALIFICATION: Record<Chain['conditions'][number]['qualification'], string> = {
  any_permitted: 'anyone permitted', role: 'someone with a role', named_role: 'someone with the named role', scope_admin: 'an admin of the scope', marking_holder: 'someone cleared for its markings',
};

/** What a chain's fixed condition is for (a purge, a scan…), by its name. */
const CONDITION_FOR: Record<string, string> = {
  purge: 'the purge', declassification: 'the declassification', receipt_purge: 'the receipt purge', discovery_scan: 'the discovery scan',
};

/** A step's rule in words: who qualifies, and what it is for (the connection, the Action type's policy, Silo's minimum). Never its id. */
function ruleText(rule: string, conditions: Chain['conditions'], connectionName: (id: string) => string): string {
  const condition = conditions.find((x) => x.id === rule);
  const who = condition === undefined ? 'An approver' : `${QUALIFICATION[condition.qualification].replace(/^./, (x) => x.toUpperCase())}${condition.requiresAdmin ? ', an admin' : ''}`;
  const [kind, id] = rule.split(':');
  if (kind === 'connection' && id !== undefined) return `${who}, for ${connectionName(id)}`;
  if (kind === 'action_type') return `${who}, by the Action type's policy`;
  if (kind === 'physical_floor') return `${who}, Silo's minimum for a physical change`;
  return CONDITION_FOR[rule] === undefined ? who : `${who}, for ${CONDITION_FOR[rule]}`;
}

/** What is being approved, read as the approver, with the hash a decision quotes. */
/** Objects whose findings an approver reads beside a change, at most. */
const FINDINGS_OBJECTS = 10;

/** One object's current findings, as the approver may see them; a clause finding opens to its clauses, word by word (D314). */
function ObjectFindings({ objectTypeId, objectId }: { objectTypeId: string; objectId: string }) {
  const found = useQuery('listObjectFindings', { params: { objectTypeId, objectId }, query: {} });
  const [open, setOpen] = useState<string | undefined>();
  const current = (found.data?.findings ?? []).filter((f) => f.current);
  if (current.length === 0) return null;
  return (
    <ul className={styles.plainList}>
      {current.map((f) => (
        <li key={f.id} className={styles.stack} data-grow-host="">
          <span className={styles.row}>
            <Badge tone={f.detector === 'clause_comparison' ? 'warn' : 'neutral'}>{humanise(f.detector)}</Badge>
            <span>{f.detector === 'clause_comparison' && f.computation.clauses !== undefined
              ? `${plural(f.computation.clauses.missing, 'clause')} missing, ${f.computation.clauses.changed} changed, ${f.computation.clauses.added} added`
              : statementOf(f)}</span>
            <Link href={findingHref(f.id) as never}>Open</Link>
            {f.detector === 'clause_comparison' ? <Button size="sm" variant="ghost" onClick={() => setOpen(open === f.id ? undefined : f.id)}>{open === f.id ? 'Hide the clauses' : 'Show the clauses'}</Button> : null}
          </span>
          {open === f.id ? <ClauseExplanation findingId={f.id} /> : null}
        </li>
      ))}
    </ul>
  );
}

/** D314: what recognition has found on the records a change writes, beside the change, so an approver weighs it (a contract's missing clause among them). */
function ChangeFindings({ objectTypeId, objectIds }: { objectTypeId: string; objectIds: string[] }) {
  if (objectIds.length === 0) return null;
  const shown = objectIds.slice(0, FINDINGS_OBJECTS);
  return (
    <Section title="Findings on what it changes" description="Current findings on the records this change writes, as you may see them.">
      {shown.map((id) => <ObjectFindings key={id} objectTypeId={objectTypeId} objectId={id} />)}
      <p className={styles.muted}>{objectIds.length > FINDINGS_OBJECTS ? `The first ${FINDINGS_OBJECTS} of ${formatNumber(objectIds.length)} records. ` : ''}Records with none show nothing.</p>
    </Section>
  );
}

function useSubject(chain: Chain): { hash: string | null | undefined; body: React.ReactNode; error: unknown; undo?: { status: 'possible' | 'partial' | 'impossible'; confirmRequired: boolean } } {
  const { lookup } = useVocabulary();
  const s = chain.subject;
  const mutation = useQuery('getMutation', s.kind === 'mutation' ? { params: { mutationId: s.id } } : null);
  const scan = useQuery('getScanAuthorisation', s.kind === 'discovery_scan' ? { params: { authorisationId: s.id } } : null);
  const declass = useQuery('readDeclassification', s.kind === 'declassification' ? { params: { declassificationId: s.id } } : null);
  const receiptPurge = useQuery('getReceiptPurge', s.kind === 'receipt_purge' ? { params: { purgeId: s.id } } : null);
  const purge = useQuery('getPurge', s.kind === 'purge' && s.siloId !== null ? { params: { siloId: s.siloId, purgeId: s.id } } : null);
  if (s.kind === 'mutation') {
    const m = mutation.data;
    return { hash: m?.diffHash, error: mutation.error, ...(m === undefined ? {} : { undo: m.undo }), body: m === undefined ? <Loading label="Reading the change" block={false} /> : (
      <div className={styles.stack} data-grow-host="">
        <p>{plural(m.rowCount, 'record')} of {lookup?.typeName(m.objectTypeId, true) ?? 'objects'}, {m.riskClass} risk{m.dryRun ? ', a dry run' : ''}. <Link href={hrefWith('/governance/changes/', { change: m.id })}>Open the change</Link></p>
        <ChangePreview mutation={m} />
        <ChangeFindings objectTypeId={m.objectTypeId} objectIds={[...new Set((m.preview?.rows ?? []).map((r) => r.objectId))]} />
      </div>
    ) };
  }
  if (s.kind === 'discovery_scan') {
    const a = scan.data;
    return { hash: a?.documentHash, error: scan.error, body: a === undefined ? <Loading label="Reading the scan" block={false} /> : (
      <Properties columns={1} items={[
        ['Targets', <span key="t" className={styles.mono}>{a.ranges.join(', ')}</span>], ['Methods', a.methods.map(humanise).join(', ')],
        ['Host bound', formatNumber(a.maxHosts)], ['Valid until', <Time key="e" value={a.expiresAt} exact />],
        ['Document hash', <span key="h" className={styles.mono}>{a.documentHash}</span>],
      ]} />
    ) };
  }
  if (s.kind === 'declassification') {
    const d = declass.data;
    return { hash: d?.diffHash, error: declass.error, body: d === undefined ? <Loading label="Reading it" block={false} /> : (
      <Properties columns={1} items={[
        ['Taken off', humanise(d.resource.type)], ['Why', d.justification], ['People gaining access', formatNumber(d.preview.readersGainingAccess)],
        ['Downstream losing it', d.applyDownstream ? formatNumber(d.preview.downstreamLosing) : 'Not applied downstream'],
      ]} />
    ) };
  }
  if (s.kind === 'receipt_purge') {
    const p = receiptPurge.data;
    return { hash: p?.documentHash, error: receiptPurge.error, body: p === undefined ? <Loading label="Reading it" block={false} /> : (
      <Properties columns={1} items={[
        ['Purges', p.scope === 'receipt' ? 'One receipt\'s values' : 'Every receipt\'s values for one object'], ['Receipts', formatNumber(p.receipts)],
        ['Asked', <Time key="r" value={p.requestedAt} />],
      ]} />
    ) };
  }
  const p = purge.data;
  return { hash: p?.documentHash, error: purge.error, body: p === undefined ? <Loading label="Reading it" block={false} /> : (
    <Properties columns={1} items={[
      ['Purges', humanise(p.scope)], ['Also removes', [p.impact.warehouse ? 'its Warehouse rows' : '', p.impact.importedRows ? 'imported rows' : '', ...p.impact.timelines.map(() => 'a timeline')].filter(Boolean).join(', ') || 'Nothing else'],
      ['Asked', <Time key="r" value={p.requestedAt} />],
    ]} />
  ) };
}

function ChainDetail({ chainId, onClose }: { chainId: string; onClose: () => void }) {
  const read = useQuery('getApprovalChain', { params: { chainId } });
  const c = read.data;
  if (c === undefined) return <Dialog open onClose={onClose} drawer title="Approval">{read.status === 'error' ? <ErrorMessage error={read.error} onRetry={read.refetch} /> : <Loading label="Reading it" />}</Dialog>;
  return <ChainBody key={c.id} chain={c} onClose={onClose} />;
}

function ChainBody({ chain: c, onClose }: { chain: Chain; onClose: () => void }) {
  const say = useToast();
  const people = useDirectory();
  const connectionName = useConnectionNames();
  const workspace = useWorkspace();
  const decide = useMutation('decideApproval', { invalidates: ['listApprovalInbox', 'getMutation', 'getApprovalChain'] });
  const [comment, setComment] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const mine = c.requesterMembershipId === workspace.session.membershipId;
  const subject = useSubject(c);
  const pending = c.status === 'pending';
  const offered = c.steps.some((s) => s.offered && s.decision === null);
  const ticking = subject.undo?.confirmRequired === true;
  const run = async (decision: 'approved' | 'rejected') => {
    if (subject.hash == null) return;
    const r = await decide.run({ params: { chainId: c.id }, body: {
      decision, diffHash: subject.hash, ...(comment.trim() !== '' ? { comment: comment.trim() } : {}),
      // D347: approving what cannot all be undone, with the approver's tick.
      ...(decision === 'approved' && ticking ? { confirmIrreversible: true as const } : {}),
    } });
    if (r.ok) {
      say(decision === 'approved' ? (r.data.status === 'approved' ? 'Approved: it goes ahead' : 'Approved; it waits for the others') : 'Rejected');
      setRejecting(false);
    }
  };
  return (
    <Dialog open onClose={onClose} drawer title={SUBJECT[c.subjectKind]} busy={decide.pending}
      description={<span className={styles.row}><Badge tone={STATUS[c.status].tone}>{STATUS[c.status].label}</Badge><span>{c.approvalsReceived} of {c.approvalsRequired} approvals</span></span>}>
      <div className={styles.stack} data-grow-host="">
        <Properties items={[
          ['Asked by', people.nameOf(c.requesterMembershipId)], ['Asked', <Time key="a" value={c.createdAt} />],
          ['Expires', <Time key="e" value={c.expiresAt} exact />], ['Order', c.sequential ? 'One after another' : 'Any order'],
        ]} />
        {c.floorOverrodePolicy ? <Banner tone="info">Silo's minimum for this kind of change asks for more than your policy does.</Banner> : null}
        <Section title="What you are approving">
          {subject.error !== undefined ? <ErrorMessage error={subject.error} /> : subject.body}
        </Section>
        <Section title="Who may approve">
          <ul className={styles.plainList}>{c.conditions.map((x) => (
            <li key={x.id}>{plural(x.count, 'approval')} from {QUALIFICATION[x.qualification]}{x.requiresAdmin ? ', an admin' : ''}{x.selfApprovalPermitted ? '' : '; never the requester'}</li>
          ))}</ul>
          {c.standingApproverMembershipId !== null ? (
            <Banner tone="info">Approved in advance by {people.nameOf(c.standingApproverMembershipId)}'s standing approval for a Cron, within its bounds.</Banner>
          ) : null}
          {c.standingFallback !== null ? (
            <Banner tone="info">A Cron's standing approval could not cover this change: {STANDING_FALLBACK[c.standingFallback]}. It waits for people.</Banner>
          ) : null}
          {c.valueConditions.length > 0 ? (
            <ul className={styles.plainList} aria-label="Why a policy applies">{c.valueConditions.map((v) => (
              <li key={v.policyId}>
                {v.evaluated ? 'Asked for because its values meet ' : 'Asked for because a policy changed after the preview, so its condition was not checked: '}
                <code className={styles.mono}>{v.condition}</code>
              </li>
            ))}</ul>
          ) : null}
          <DataTable label="Steps" rows={c.steps} rowKey={(s) => s.id} dense columns={[
            { id: 'rule', header: 'Step', primary: true, cell: (s) => `${s.sequence !== null ? `${s.sequence}. ` : ''}${ruleText(s.qualifyingRule, c.conditions, connectionName)}` },
            { id: 'who', header: 'Approver', width: 'md', cell: (s) => (s.approverMembershipId === null ? (s.offered ? 'Open' : 'Not yet offered') : people.nameOf(s.approverMembershipId)) },
            { id: 'decision', header: 'Decision', width: 'md', cell: (s) => (s.decision === null ? '—' : <Status tone={s.decision === 'approved' ? 'ok' : 'danger'}>{s.decision}{s.decidedAt !== null ? ', ' : ''}{s.decidedAt !== null ? <Time value={s.decidedAt} /> : null}</Status>) },
          ]} />
        </Section>
        {pending ? (
          <Panel>
            <div className={styles.form}>
              {mine ? <Banner tone="info">You asked for this; someone else approves it unless self-approval is permitted.</Banner> : null}
              {!offered ? <Banner tone="info">No step is open to you now: it may be another's turn.</Banner> : null}
              <TextArea label="Comment (optional)" rows={2} value={comment} onChange={(e) => setComment(e.target.value)} hint="Recorded with your decision." />
              {ticking && subject.undo !== undefined ? <UndoConfirm undo={subject.undo} checked={understood} onChange={setUnderstood} doing="approve" /> : null}
              {decide.error !== undefined ? <ErrorMessage error={decide.error} /> : null}
              <FormActions>
                <Button variant="ghost" blocked={decide.blocked} disabled={subject.hash == null} onClick={() => setRejecting(true)}>Reject</Button>
                <Button variant="primary" pending={decide.pending} disabled={ticking && !understood}
                  blocked={decide.blocked ?? (subject.hash == null ? 'Read what is being approved first' : undefined)} onClick={() => void run('approved')}>Approve what you read</Button>
              </FormActions>
            </div>
          </Panel>
        ) : null}
      </div>
      <Dialog open={rejecting} onClose={() => setRejecting(false)} title="Reject it?" size="sm" busy={decide.pending}>
        <div className={styles.form}>
          <p>It does not go ahead. The person who asked is told, with your comment.</p>
          <FormActions><Button onClick={() => setRejecting(false)}>Cancel</Button><Button variant="danger" pending={decide.pending} onClick={() => void run('rejected')}>Reject</Button></FormActions>
        </div>
      </Dialog>
    </Dialog>
  );
}

/** The approvals waiting (for you, or all you may see), each opening to what is approved. Also an app's widget. */
export function ApprovalInbox({ forMe, chainParam = 'chain' }: { forMe: boolean; chainParam?: string }) {
  const people = useDirectory();
  const [params, set] = useParams();
  const inbox = useQuery('listApprovalInbox', { query: { limit: 100, ...(forMe ? { forMe: 'true' as const } : {}) } }, { refreshMs: 60_000 });
  const id = params.get(chainParam);
  return (
    <>
      <QueryView query={inbox} what="Approvals" isEmpty={(d) => d.chains.length === 0} empty={<Tutorial of="governance.approvals" icon="check" title="Nothing waits for you">When a change, purge, scan or declassification needs your approval, it is here.</Tutorial>}>
        {(d) => (
          <DataTable label="Approvals" rows={d.chains} rowKey={(c) => c.id} rowHref={(c) => `?${new URLSearchParams({ ...Object.fromEntries(params), [chainParam]: c.id }).toString()}`} columns={[
            { id: 'what', header: 'What', primary: true, cell: (c) => <span className={styles.row}>{SUBJECT[c.subjectKind]}{c.riskClass !== null ? <Badge tone={c.riskClass === 'physical' ? 'danger' : c.riskClass === 'external' ? 'warn' : 'neutral'}>{c.riskClass}</Badge> : null}</span> },
            { id: 'by', header: 'Asked by', width: 'md', cell: (c) => people.nameOf(c.requesterMembershipId) },
            { id: 'progress', header: 'Approvals', width: 'sm', cell: (c) => `${c.approvalsReceived} of ${c.approvalsRequired}` },
            { id: 'state', header: 'State', width: 'sm', cell: (c) => <Badge tone={STATUS[c.status].tone}>{STATUS[c.status].label}</Badge> },
            { id: 'expires', header: 'Expires', width: 'md', sortValue: (c) => c.expiresAt, cell: (c) => <Time value={c.expiresAt} /> },
          ]} />
        )}
      </QueryView>
      {id !== null ? <ChainDetail key={id} chainId={id} onClose={() => set({ [chainParam]: undefined })} /> : null}
    </>
  );
}

export function Approvals() {
  const [params, set] = useParams();
  const forMe = params.get('all') !== '1';
  usePageContext({ scope: { kind: 'page', page: 'governance' }, scopeLabel: 'Approvals' });
  return (
    <Page title="Approvals" description="What waits for a person's decision. You approve exactly what you read: if it changes after you looked, your decision is refused." crumbs={[{ label: 'Governance' }]}>
      <Toolbar><Checkbox label="Show every approval, not only those waiting for me" checked={!forMe} onChange={() => set({ all: forMe ? '1' : undefined })} /></Toolbar>
      <ApprovalInbox forMe={forMe} />
    </Page>
  );
}
