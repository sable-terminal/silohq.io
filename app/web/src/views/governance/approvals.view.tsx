'use client';

// Approvals (spec 44): what waits for a person's decision: a governed change, a Silo purge, a
// receipt purge, a declassification or a discovery scan. Each opens to the thing itself (the
// change's diff, the scan's document, the declassification's preview) and the approver's
// decision quotes the hash of exactly what they read (D264), so a subject that changed after
// they looked is refused rather than approved unseen. A chain shows its conditions and every
// step: who may approve, who did, in order where it is sequential.

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge, Status } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions, TextArea, TextField } from '../../components/field.component.tsx';
import { Panel, Properties, Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyState, ErrorMessage, Loading } from '../../components/states.component.tsx';
import { Icon } from '../../components/icon.component.tsx';
import { TabPanel, Tabs, type TabDef } from '../../components/tabs.component.tsx';
import { typing } from '../../shell/shortcuts.shell.ts';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, usePermit, useQuery } from '../../data/query.data.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { useConnectionNames } from '../../hooks/connections.hook.ts';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { referenceOf, useReferenceTitle } from '../../hooks/reference.hook.ts';
import { usePageContext, useWorkspace } from '../../shell/context.shell.tsx';
import { formatNumber, humanise, plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { ChangePreview } from './changes.view.tsx';
import { UndoConfirm } from './undo.view.tsx';
import { ClauseExplanation, statementOf } from '../explorer/findings.view.tsx';
import { findingHref } from '../../navigation/links.navigation.ts';
import styles from './governance.view.module.css';
import q from './approvals.view.module.css';
import { Tutorial } from '../tutorial.view.tsx';

type Chain = Output<'getApprovalChain'>;

const SUBJECT: Record<Chain['subjectKind'], string> = {
  mutation: 'A change', purge: 'A Silo purge', receipt_purge: 'A receipt purge', declassification: 'A declassification', discovery_scan: 'A discovery scan',
  bulk_load: 'A bulk load',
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
  bulk_load: 'the bulk load',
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
  const load = useQuery('getBulkLoad', s.kind === 'bulk_load' ? { params: { loadId: s.id } } : null);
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
  if (s.kind === 'bulk_load') {
    // D438: one write of every record a load moves, read as the approver: from where, into where, how many, how each field is filled.
    const l = load.data;
    return { hash: l?.documentHash, error: load.error, body: l === undefined ? <Loading label="Reading the load" block={false} /> : (
      <div className={styles.stack} data-grow-host="">
        <Properties columns={1} items={[
          ['Moves', `${l.recordsCounted === null ? 'Its' : formatNumber(l.recordsCounted)} records from ${l.definition.from.label} into ${l.definition.to.label}`],
          ['Writes them', `${l.definition.operation === 'upsert' ? 'Created or updated' : 'Created'}, ${l.via === 'batch' ? 'many to a request' : l.via === 'job' ? 'by import jobs the system runs' : 'one at a time'}`],
          ['Each record', l.definition.mapping.map((m) => `${m.to} ${m.from !== undefined ? `from ${m.from}` : m.template !== undefined ? `as ${m.template}` : `set to ${String(m.value)}`}`).join('; ')],
          ['Document hash', <span key="h" className={styles.mono}>{l.documentHash}</span>],
        ]} />
        <p><Link href={hrefWith('/connect/loads/', { load: l.id })}>Open the load</Link></p>
      </div>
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

/** A value as the queue says it, short: "empty", the figure or the words, cut at 28 characters. */
function brief(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'empty';
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return text.length > 28 ? `${text.slice(0, 27)}…` : text;
}

/**
 * A chain in a few words, as its row in the queue and its heading say it: for a change, the Action and what it writes
 * ("Set score: 1 record of Contacts") and, for one record, what changes on it ("Score 20 → 77"), read from the preview the
 * proposer and approvers are shown.
 */
export function useChainSummary(c: Chain): { title: string; change?: string | undefined } {
  const { lookup, data: vocabulary } = useVocabulary();
  const isChange = c.subject.kind === 'mutation';
  const mutation = useQuery('getMutation', isChange ? { params: { mutationId: c.subject.id } } : null, { staleMs: 60_000 });
  const permit = usePermit('listActionTypes');
  const types = useQuery('listActionTypes', isChange && permit.allowed === true ? { query: { status: 'confirmed', limit: 500 } } : null, { staleMs: 5 * 60_000 });
  const m = mutation.data;
  const rows = m?.preview?.rows ?? [];
  const fields = rows.filter((r) => r.field !== null);
  const first = m !== undefined && m.rowCount === 1 ? fields[0] : undefined;
  // UI polish, 8 Dec 2026: a field naming another record says that record's name ("Supplier Avonside Castings"), not its key.
  const reference = first === undefined || m === undefined ? undefined : referenceOf(vocabulary, m.objectTypeId, first.field!);
  const priorTitle = useReferenceTitle(reference, first?.connectionId ?? '', first?.priorAbsent === true ? undefined : first?.prior);
  const proposedTitle = useReferenceTitle(reference, first?.connectionId ?? '', first?.proposedAbsent === true || first?.proposedUnknown === true ? undefined : first?.proposed);
  if (m === undefined) return { title: SUBJECT[c.subjectKind] };
  // One record is named by its reference in its system ("PO-1182"); more are counted.
  const what = m.rowCount === 1 && rows[0] !== undefined ? rows[0].entityReference : `${plural(m.rowCount, 'record')} of ${lookup?.typeName(m.objectTypeId, true) ?? 'objects'}`;
  const action = m.genericEdit ? undefined : types.data?.actionTypes.find((t) => t.current?.id === m.actionTypeVersionId)?.displayName;
  // Walkthrough, 6 Dec 2026: a revert read as the Action it undoes ("Put an order on hold: …"), as if approving it again.
  const title = m.origin === 'revert' ? `Undo${action !== undefined ? ` ${action}` : ' a change'}: ${what}`
    : action !== undefined ? `${action}: ${what}` : `${m.genericEdit ? 'An edit to' : 'A change to'} ${what}`;
  if (m.rowCount !== 1 || rows.length === 0) return { title };
  if (first === undefined) {
    const op = rows[0]!;
    return { title, change: op.operation === 'delete' ? 'Removes the record' : op.operation === 'create' ? 'A new record' : op.customAction !== undefined ? humanise(op.customAction) : undefined };
  }
  const named = reference?.label ?? vocabulary?.objectTypes.find((t) => t.id === m.objectTypeId)?.properties.find((x) => x.apiName === first.field)?.displayName;
  const was = first.priorAbsent ? 'empty' : priorTitle ?? brief(first.prior);
  const value = first.proposedUnknown === true ? 'set by the system' : first.proposedAbsent ? 'removed' : proposedTitle ?? brief(first.proposed);
  const change = `${named ?? humanise(first.field!)} ${was} → ${value}`;
  return { title, change: fields.length > 1 ? `${change}, and ${plural(fields.length - 1, 'other field')}` : change };
}

const RISK_TONE = { data: 'neutral', bulk: 'neutral', external: 'warn', physical: 'danger' } as const;

function ChainDetail({ chainId, onClose }: { chainId: string; onClose: () => void }) {
  const read = useQuery('getApprovalChain', { params: { chainId } });
  const c = read.data;
  if (c === undefined) return <Dialog open onClose={onClose} drawer title="Approval">{read.status === 'error' ? <ErrorMessage error={read.error} onRetry={read.refetch} /> : <Loading label="Reading it" />}</Dialog>;
  return <ChainBody key={c.id} chain={c} onClose={onClose} />;
}

function ChainBody({ chain: c, onClose, pane = false, forYou, onDecided }: {
  chain: Chain;
  /** The drawer's close; the queue's pane has none. */
  onClose?: () => void;
  /** Shown in the queue, beside the list, rather than in a drawer. */
  pane?: boolean;
  /** Whether a step waits for this person now, where the queue knows it; undefined where it is not known. */
  forYou?: boolean | undefined;
  /** After a decision is recorded: the queue opens the next. */
  onDecided?: ((chainId: string) => void) | undefined;
}) {
  const say = useToast();
  const people = useDirectory();
  const connectionName = useConnectionNames();
  const workspace = useWorkspace();
  const { title, change } = useChainSummary(c);
  const decide = useMutation('decideApproval', { invalidates: ['listApprovalInbox', 'getMutation', 'getApprovalChain'] });
  const [comment, setComment] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const mine = c.requesterMembershipId === workspace.session.membershipId;
  // Walkthrough, 6 Dec 2026: the only member asked, and nothing lets the requester approve: nobody ever can.
  const alone = mine && !c.conditions.some((x) => x.selfApprovalPermitted) && people.members.filter((m) => m.status === 'active').length === 1;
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
      onDecided?.(c.id);
    }
  };

  const what = (
    <Section title="What you are approving">
      {subject.error !== undefined ? <ErrorMessage error={subject.error} /> : subject.body}
    </Section>
  );
  const who = (
    <Section title="Who may approve">
      <ul className={styles.plainList}>
        {c.conditions.map((x) => (
          <li key={x.id}>{plural(x.count, 'approval')} from {QUALIFICATION[x.qualification]}{x.requiresAdmin ? ', an admin' : ''}{x.selfApprovalPermitted ? '' : '; never the requester'}</li>
        ))}
        {pane && c.approvalsRequired > 1 ? <li>{c.sequential ? 'One after another, in order' : 'In any order'}</li> : null}
      </ul>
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
  );
  const floor = c.floorOverrodePolicy ? <Banner tone="info">Silo's minimum for this kind of change asks for more than your policy does.</Banner> : null;
  const buttons = (
    <FormActions>
      <Button variant="ghost" blocked={decide.blocked} disabled={subject.hash == null} onClick={() => setRejecting(true)}>Reject</Button>
      <Button variant="primary" pending={decide.pending} disabled={ticking && !understood}
        blocked={decide.blocked ?? (subject.hash == null ? 'Read what is being approved first' : undefined)} onClick={() => void run('approved')}>Approve what you read</Button>
    </FormActions>
  );
  const rejectDialog = (
    <Dialog open={rejecting} onClose={() => setRejecting(false)} title="Reject it?" size="sm" busy={decide.pending}>
      <div className={styles.form}>
        <p>It does not go ahead. The person who asked is told, with your comment.</p>
        <FormActions><Button onClick={() => setRejecting(false)}>Cancel</Button><Button variant="danger" pending={decide.pending} onClick={() => void run('rejected')}>Reject</Button></FormActions>
      </div>
    </Dialog>
  );

  if (pane) {
    // The queue: what it is and how long it has, then what is approved, then who may approve; the decision stays in view.
    return (
      <article className={q.pane} aria-label="Approval">
        <div className={q.paneScroll}>
          <div className={q.paneInner}>
            <header className={q.paneHead}>
              <p className={q.kicker}>
                {SUBJECT[c.subjectKind]}
                {c.riskClass !== null && c.riskClass !== 'data' ? <Badge tone={RISK_TONE[c.riskClass]}>{`${humanise(c.riskClass)} risk`}</Badge> : null}
              </p>
              <h2 className={q.paneTitle}>{title}</h2>
              {change !== undefined ? <p className={q.paneChange}>{change}</p> : null}
              <p className={q.paneFacts}>
                <Badge tone={STATUS[c.status].tone}>{STATUS[c.status].label}</Badge>
                <span>{c.approvalsReceived} of {c.approvalsRequired} approvals</span>
                <span>Asked by {people.nameOf(c.requesterMembershipId)}, <Time value={c.createdAt} /></span>
                {pending ? <span>Expires <Time value={c.expiresAt} /></span> : null}
              </p>
            </header>
            {floor}
            {what}
            {who}
          </div>
        </div>
        {pending ? (
          <div className={q.decide} role="group" aria-label="Your decision">
            {forYou === false ? (
              alone ? (
                <Banner tone="warn" title="Nobody can approve this yet">
                  You are the only member of your organisation, and the person who asks never approves their own change. Invite someone
                  who may approve it, or let the proposer approve in <Link href="/settings/approval-routing/">Approval routing</Link>; a
                  routing policy applies to changes proposed after it, so propose this again once it is set.
                </Banner>
              ) : <p className={q.notYours}><Icon name="info" size={14} />{mine
                // ENG-810: what makes someone an approver, where a person waits on one.
                ? <>You asked for this. It waits for the approvers it needs: someone holding a role that approves changes (<Link href="/settings/roles/">Roles</Link>) who may use the system it writes to (the connection&apos;s Access).</>
                : 'This waits for someone else: you may read it, and they decide.'}</p>
            ) : (
              <div className={q.decideRow}>
                <div className={q.decideNote}>
                  {mine ? <p className={q.notYours}><Icon name="info" size={14} />You asked for this; someone else approves it unless self-approval is permitted.</p> : null}
                  {ticking && subject.undo !== undefined ? <UndoConfirm undo={subject.undo} checked={understood} onChange={setUnderstood} doing="approve" /> : null}
                  <TextField label="Comment (optional)" value={comment} maxLength={2000} onChange={(e) => setComment(e.target.value)} hint="Recorded with your decision, and told to the person who asked." />
                  {decide.error !== undefined ? <ErrorMessage error={decide.error} /> : null}
                </div>
                {buttons}
              </div>
            )}
          </div>
        ) : null}
        {rejectDialog}
      </article>
    );
  }

  return (
    <Dialog open onClose={onClose ?? (() => undefined)} drawer title={SUBJECT[c.subjectKind]} busy={decide.pending}
      description={<span className={styles.row}><Badge tone={STATUS[c.status].tone}>{STATUS[c.status].label}</Badge><span>{c.approvalsReceived} of {c.approvalsRequired} approvals</span></span>}>
      <div className={styles.stack} data-grow-host="">
        <Properties items={[
          ['Asked by', people.nameOf(c.requesterMembershipId)], ['Asked', <Time key="a" value={c.createdAt} />],
          ['Expires', <Time key="e" value={c.expiresAt} exact />], ['Order', c.sequential ? 'One after another' : 'Any order'],
        ]} />
        {floor}
        {what}
        {who}
        {pending ? (
          <Panel>
            <div className={styles.form}>
              {mine ? <Banner tone="info">You asked for this; someone else approves it unless self-approval is permitted.</Banner> : null}
              {!offered ? <Banner tone="info">No step is open to you now: it may be another's turn.</Banner> : null}
              <TextArea label="Comment (optional)" rows={2} value={comment} onChange={(e) => setComment(e.target.value)} hint="Recorded with your decision." />
              {ticking && subject.undo !== undefined ? <UndoConfirm undo={subject.undo} checked={understood} onChange={setUnderstood} doing="approve" /> : null}
              {decide.error !== undefined ? <ErrorMessage error={decide.error} /> : null}
              {buttons}
            </div>
          </Panel>
        ) : null}
      </div>
      {rejectDialog}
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
            { id: 'what', header: 'What', primary: true, cell: (c) => <span className={styles.row}>{SUBJECT[c.subjectKind]}{c.riskClass !== null ? <Badge tone={RISK_TONE[c.riskClass]}>{c.riskClass}</Badge> : null}</span> },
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

// ----------------------------------------------------------------------------- the queue (the production UI, 4 Dec 2026)
// Approvals as a queue a person works through: what waits down a rail, soonest to expire first; the one chosen open beside
// it, read and decided there; and after each decision the next opens, until nothing waits. J and K move through the list.

type QueueView = 'mine' | 'all' | 'asked';

/** Soonest to expire first: what must be decided before it lapses comes first. */
const byDue = (a: Chain, b: Chain) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt);

const EMPTY: Record<QueueView, string> = {
  mine: 'Nothing waits for you.', all: 'Nothing waits for anyone you can see.', asked: 'Nothing you asked for is waiting.',
};

/** Within four hours of expiring: said so in the queue. An expired chain discards its change. */
const SOON_MS = 4 * 3_600_000;

function QueueItem({ chain: c, current, href }: { chain: Chain; current: boolean; href: string }) {
  const people = useDirectory();
  const { title, change } = useChainSummary(c);
  const soon = Date.parse(c.expiresAt) - Date.now() < SOON_MS;
  return (
    <li>
      <Link href={href as never} scroll={false} className={q.item} aria-current={current ? 'true' : undefined} data-chain={c.id}>
        <span className={q.itemTitle}>{title}</span>
        {change !== undefined ? <span className={q.itemChange}>{change}</span> : null}
        <span className={q.itemMeta}>
          <span>{people.nameOf(c.requesterMembershipId)}</span>
          <span aria-hidden="true">·</span>
          <span>{c.approvalsReceived} of {c.approvalsRequired} approvals</span>
          {c.riskClass === 'external' || c.riskClass === 'physical' ? <Badge tone={RISK_TONE[c.riskClass]}>{c.riskClass}</Badge> : null}
        </span>
        <span className={q.itemDue} data-soon={soon ? '' : undefined}>Expires <Time value={c.expiresAt} /></span>
      </Link>
    </li>
  );
}

function ChainPane({ chainId, forYou, onDecided }: { chainId: string; forYou: boolean | undefined; onDecided: (chainId: string) => void }) {
  const read = useQuery('getApprovalChain', { params: { chainId } });
  const c = read.data;
  if (c === undefined) {
    return <div className={q.paneWait}>{read.status === 'error' ? <ErrorMessage error={read.error} onRetry={read.refetch} /> : <Loading label="Reading it" />}</div>;
  }
  return <ChainBody key={c.id} chain={c} pane forYou={forYou} onDecided={onDecided} />;
}

/**
 * ENG-775: requests that a connected system be given to a team or the whole organisation, beyond what the person who made it
 * may grant. A super admin sees each waiting one, with one click to give it or not; anyone else sees what they asked, waiting.
 */
function AccessRequests() {
  const say = useToast();
  const workspace = useWorkspace();
  const people = useDirectory();
  const connectionName = useConnectionNames();
  const read = useQuery('listConnectionAccessRequests', { query: {} }, { refreshMs: 60_000 });
  const decide = useMutation('decideConnectionAccess', { invalidates: ['listConnectionAccessRequests', 'listConnectionGrants'] });
  const me = workspace.session.membershipId;
  const waiting = (read.data?.requests ?? []).filter((r) => r.decidedAt === null);
  if (waiting.length === 0) return null;
  const toWhom = (r: (typeof waiting)[number]) => (r.wholeOrganisation ? 'everyone in the organisation' : people.scopeName(r.granteeScopeId));
  return (
    <section className={q.access} aria-label="Who may use a connected system">
      <h2 className={q.accessTitle}>Who may use a connected system</h2>
      <ul className={q.accessList}>
        {waiting.map((r) => {
          const theirs = r.requestedBy !== me;
          const system = connectionName(r.connectionId);
          return (
            <li key={r.id} className={q.accessItem} data-access-request={r.id}>
              <p>
                {theirs ? <>{people.nameOf(r.requestedBy)} asks that {system} be given to {toWhom(r)}, to read.</>
                  : <>You asked that {system} be given to {toWhom(r)}. It waits for a super admin.</>}
                {' '}<Time value={r.createdAt} />
              </p>
              {theirs ? (
                <div className={q.accessActions}>
                  <Button size="sm" variant="primary" pending={decide.pending} onClick={async () => {
                    const done = await decide.run({ params: { requestId: r.id }, body: { decision: 'approved' } });
                    if (done.ok) say(`${system} is given to ${toWhom(r)}. ${people.nameOf(r.requestedBy)} is told.`);
                  }}>Give it to them</Button>
                  <Button size="sm" pending={decide.pending} onClick={async () => {
                    const done = await decide.run({ params: { requestId: r.id }, body: { decision: 'declined' } });
                    if (done.ok) say(`Not given. ${people.nameOf(r.requestedBy)} is told.`);
                  }}>Not now</Button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {decide.error !== undefined ? <ErrorMessage error={decide.error} /> : null}
    </section>
  );
}

export function Approvals() {
  const [params, set] = useParams();
  const workspace = useWorkspace();
  usePageContext({ scope: { kind: 'page', page: 'governance' }, scopeLabel: 'Approvals' });
  useEffect(() => {
    document.title = 'Approvals · Silo';
  }, []);
  // ?all=1 is the address the page had before the queue.
  const view: QueueView = params.get('view') === 'asked' ? 'asked' : params.get('view') === 'all' || params.get('all') === '1' ? 'all' : 'mine';
  // ENG-564: someone who approves nothing still sees what they asked for, and is told plainly why nothing else is here.
  const approver = usePermit('listApprovalInbox').allowed;
  const forMe = useQuery('listApprovalInbox', approver === false ? null : { query: { limit: 100, forMe: 'true' as const } }, { refreshMs: 60_000 });
  const every = useQuery('listApprovalInbox', approver === false ? null : { query: { limit: 100 } }, { refreshMs: 60_000 });
  const askedFor = useQuery('listMyApprovalRequests', { query: { limit: 100 } }, { refreshMs: 60_000 });
  // Decided here, and gone from "For you" at once, before the list is read again.
  const [decided, setDecided] = useState<ReadonlySet<string>>(() => new Set());
  const me = workspace.session.membershipId;
  const lists: Record<QueueView, Chain[] | undefined> = {
    mine: approver === false ? [] : forMe.data?.chains.filter((c) => !decided.has(c.id)).sort(byDue),
    all: approver === false ? [] : every.data?.chains.slice().sort(byDue),
    asked: askedFor.data?.chains.filter((c) => c.requesterMembershipId === me).sort(byDue),
  };
  const shown = lists[view];
  const query = view === 'mine' ? forMe : view === 'all' ? every : askedFor;
  const chosen = params.get('chain') ?? shown?.[0]?.id;
  const order = (shown ?? []).map((c) => c.id).join(' ');

  const pick = useCallback((id: string | undefined) => {
    set({ chain: id });
    if (id !== undefined) requestAnimationFrame(() => document.querySelector(`[data-chain="${id}"]`)?.scrollIntoView({ block: 'nearest' }));
  }, [set]);
  const onDecided = (id: string) => {
    const list = shown ?? [];
    const at = list.findIndex((c) => c.id === id);
    if (view === 'mine') {
      const rest = list.filter((c) => c.id !== id);
      setDecided((d) => new Set(d).add(id));
      pick((rest[Math.max(0, at)] ?? rest[at - 1])?.id);
    } else {
      pick(list[at + 1]?.id ?? id);
    }
  };

  // J and K: the next and the previous in the list, as in a mail client; never while typing or in a dialog.
  useEffect(() => {
    const ids = order === '' ? [] : order.split(' ');
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || typing(event.target) || document.querySelector('dialog[open]') !== null) return;
      const key = event.key.toLowerCase();
      if (key !== 'j' && key !== 'k') return;
      const at = chosen === undefined ? -1 : ids.indexOf(chosen);
      const next = ids[key === 'j' ? at + 1 : at - 1];
      if (next === undefined) return;
      event.preventDefault();
      pick(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [order, chosen, pick]);

  const tabs: TabDef<QueueView>[] = approver === false ? [
    { id: 'mine', label: 'For you', count: 0 },
    { id: 'asked', label: 'You asked', count: lists.asked?.length },
  ] : [
    { id: 'mine', label: 'For you', count: lists.mine?.length },
    { id: 'all', label: 'All waiting', count: lists.all?.length },
    { id: 'asked', label: 'You asked', count: lists.asked?.length },
  ];
  const hrefOf = (id: string) => {
    const next = new URLSearchParams(params);
    next.set('chain', id);
    return `?${next.toString()}`;
  };
  const waitsForYou = forMe.data === undefined ? undefined : new Set(lists.mine?.map((c) => c.id));

  return (
    <div className={q.queue}>
      <div className={q.rail}>
        <div className={q.railTop}>
          <h1 className={q.railTitle}><Icon name="check" size={18} />Approvals</h1>
          <p className={q.railLead}>Nothing is written until it is approved. You approve exactly what you read: if it changes after you looked, your decision is refused.</p>
          <AccessRequests />
          <Tabs tabs={tabs} current={view} label="Which approvals" onChange={(v) => set({ view: v === 'mine' ? undefined : v, all: undefined, chain: undefined })} />
        </div>
        <TabPanel id={view}>
          <div className={q.railList}>
            {shown === undefined ? (query.status === 'error' ? <ErrorMessage error={query.error} onRetry={query.refetch} /> : <Loading label="Reading the approvals" block={false} />) : shown.length === 0 ? (
              <p className={q.railEmpty}>{view === 'mine' && approver === false ? 'Your role does not approve changes.' : EMPTY[view]}</p>
            ) : (
              <ul className={q.items} aria-label="Waiting, soonest to expire first">
                {shown.map((c) => <QueueItem key={c.id} chain={c} current={c.id === chosen} href={hrefOf(c.id)} />)}
              </ul>
            )}
          </div>
        </TabPanel>
        {shown !== undefined && shown.length > 1 ? <p className={q.railFoot}><kbd>J</kbd> and <kbd>K</kbd> move to the next and the previous</p> : null}
      </div>
      <div className={q.main}>
        {chosen !== undefined ? (
          <ChainPane key={chosen} chainId={chosen} forYou={waitsForYou?.has(chosen)} onDecided={onDecided} />
        ) : shown === undefined ? null : view === 'mine' && decided.size > 0 ? (
          <div className={q.clear}>
            <EmptyState icon="check" kind="none" title="Nothing else waits for you">
              You decided {plural(decided.size, 'approval')} here. When another needs you, it is here, and you are told.
            </EmptyState>
          </div>
        ) : view === 'mine' && approver === false ? (
          <div className={q.clear}>
            <EmptyState icon="check" kind="none" title="You do not approve changes" action={<Link href="?view=asked">What you asked for</Link>}>
              Your role does not approve changes, so nothing waits for you here. When you propose a change, it waits for those who
              approve it under You asked, and you are told when it is decided.
            </EmptyState>
          </div>
        ) : view === 'mine' ? (
          <div className={q.clear}>
            <Tutorial of="governance.approvals" icon="check" title="Nothing waits for you">When a change, purge, scan or declassification needs your approval, it is here, soonest to expire first.</Tutorial>
          </div>
        ) : (
          <div className={q.clear}>
            <EmptyState icon="check" kind="none" title={view === 'all' ? 'Nothing is waiting' : 'Nothing you asked for is waiting'}>
              {view === 'all' ? 'Every change, purge, scan and declassification you can see has been decided.' : 'What you propose waits here until its approvers decide.'}
            </EmptyState>
          </div>
        )}
      </div>
    </div>
  );
}
