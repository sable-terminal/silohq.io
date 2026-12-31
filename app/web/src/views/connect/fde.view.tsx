'use client';

// The AI engineer (spec 49 to 54; ENG-763, 26 Dec 2026: in Apps and tools, called the AI engineer). Someone says what to
// build or improve; it works through fixed steps, in order, each ending only when its checks are met: Systems ready
// (stages 0 to 4, the first four passing on their own as Silo checks the systems), Actions, Apps, Checks and detectors,
// Scenarios (the only one that may be skipped) and Hand-over. Its owner signs off each step; the server enforces the
// order, the checks and who signs (stages.service.ts). It proposes; people confirm; its service principals execute and
// never authorise. Its kind follows the deployment and the organisation's settings, never chosen, and it is paid from
// the organisation's plan within a monthly limit, so starting one asks only a name and what to build or improve.

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import type { Input, Output } from '../../api/client.api.ts';
import { Badge, Status } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { Checkbox, fieldError, FormActions, RadioGroup, SelectField, TextArea, TextField } from '../../components/field.component.tsx';
import { Menu } from '../../components/menu.component.tsx';
import { IconButton } from '../../components/button.component.tsx';
import { Page, Panel, Properties, Section, Toolbar } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, EmptyState, ErrorMessage, Loading } from '../../components/states.component.tsx';
import { TabPanel, Tabs, useTab, type TabDef } from '../../components/tabs.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useBlocked, useMutation, usePermits, useQuery } from '../../data/query.data.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { useRefreshWhile } from '../../hooks/refresh.hook.ts';
import { connectionHref } from '../../navigation/links.navigation.ts';
import { usePageContext, useWorkspace } from '../../shell/context.shell.tsx';
import { formatNumber, plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import styles from './connect.view.module.css';
import { useOwningScope } from './owningScope.view.tsx';
import { MyQuestions, UseCases } from './useCases.view.tsx';
import { Tutorial } from '../tutorial.view.tsx';

type Engagement = Output<'getEngagement'>;
type Summary = Output<'listEngagements'>['engagements'][number];
type Proposal = Output<'listFdeProposals'>['proposals'][number];
type ProposalStatus = Proposal['status'];
type Kind = Proposal['kind'];
type Escalation = Output<'listFdeEscalations'>['escalations'][number];
type Limits = Summary['rateLimits'];
type Stage = Engagement['stages'][number];
type Settings = Output<'readAiEngineerSettings'>;

const STATUS: Record<Summary['status'], { label: string; tone: 'ok' | 'warn' | 'danger' | 'neutral' | 'info' }> = {
  active: { label: 'Active', tone: 'ok' }, paused: { label: 'Paused', tone: 'warn' }, stopped: { label: 'Stopped', tone: 'danger' },
  handed_over: { label: 'Handed over', tone: 'info' }, closed: { label: 'Closed', tone: 'neutral' },
};
const PROPOSAL_STATE: Record<ProposalStatus, string> = {
  pending: 'Waiting', accepted: 'Accepted', accepted_edited: 'Accepted with changes', rejected: 'Rejected', deferred: 'Deferred', expired: 'Expired', superseded: 'Superseded', withdrawn: 'Withdrawn',
};
const KIND: Record<Kind, string> = {
  action_type: 'Action type', connector_manifest: 'Connector', connector_mapping: 'Connector mapping', cron_notify: 'Cron', dashboard: 'Dashboard', dependency_edge: 'Dependency',
  detector_configuration: 'Detector', discovery_finding: 'Discovery finding', estate_entry: 'System in scope', field_alias: 'Field name', field_authority: 'Field authority',
  heal_review: 'Repair', interface: 'Interface', link_type: 'Link type', object_type: 'Object type', object_view_layout: 'Object page layout', reliability_finding: 'Reliability finding',
  resolution_pair: 'Resolution', studio_app: 'App', time_field: 'Time field', write_enablement: 'Writes', use_case_pipeline: 'Pipeline for a use case',
};
const CAUSE: Record<Escalation['cause'], string> = {
  unsupported_transport: 'A system it cannot reach', contested_ontology_decision: 'A contested ontology decision', no_eligible_decider: 'Nobody may decide it',
  regulated_requirement: 'A regulatory requirement, for the compliance officer', repeated_stage_failure: 'A step keeps failing', physical_actuation: 'Physical actuation',
};
const PATH: Record<Escalation['path'], string> = {
  support_ticket: 'Silo support', ontology_owner: 'The ontology owner', engaging_administrator: 'The engaging administrator', compliance_officer: 'The compliance officer',
  deployment_engineer: 'The deployment engineer', operations_safety_owner: 'The operations safety owner',
};
const LIMIT: Record<keyof Limits, string> = {
  modelCallsPerMinute: 'Model calls a minute', probesPerMinute: 'Probes a minute', proposalsPerHour: 'Proposals an hour', concurrentTasks: 'Tasks at once',
  pendingProposalsPerDecider: 'Waiting proposals per person', attemptsPerTask: 'Attempts per task',
};
const BAND: Record<Proposal['confidenceBand'], 'ok' | 'warn' | 'danger'> = { high: 'ok', medium: 'warn', low: 'danger' };

/** What decided its kind, in words: it is never chosen (ENG-763). */
const KIND_SAID: Record<Summary['engagementClass'], string> = {
  standard: 'Standard',
  enterprise: 'Enterprise: paid from your contract',
  regulated: 'Regulated: regulatory requirements go to your compliance officer',
  sovereign: 'Sovereign: this Silo runs where your data must stay, and its AI uses only the models allowed here',
};

/** Each check a step ends on, in plain words (the stage's exit criteria). */
const CHECK: Record<string, string> = {
  connection_ready: 'A system is connected',
  survey_decided: 'Every system Silo found is in or out of scope',
  scope_confirmed: 'At least one system is in scope',
  in_scope_verified: 'Every system in scope is live',
  ontology_decided: 'The model of each system is settled',
  resolution_decided: 'Matching records across systems is settled',
  action_types_decided: 'Every proposed Action is decided',
  app_published: 'At least one app is published to the people who use it',
  crons_and_detectors_decided: 'Every proposed check and detector is decided',
  edges_decided: 'Every proposed dependency is decided',
  handover_accepted: 'The owner accepts the hand-over',
};

/**
 * The steps, in their fixed order, over the ten stages the server runs. Systems ready is stages 0 to 4: the first four
 * pass on their own as Silo checks the systems; the owner signs off the step at stage 4, and every step after.
 */
const STEPS: readonly { title: string; does: string; stages: readonly number[]; checks: readonly string[]; optional?: boolean }[] = [
  { title: 'Systems ready', does: 'Silo checks every system it will work on is connected, live and modelled, and asks you what it cannot settle.', stages: [0, 1, 2, 3, 4],
    checks: ['connection_ready', 'survey_decided', 'scope_confirmed', 'in_scope_verified', 'ontology_decided', 'resolution_decided'] },
  { title: 'Actions', does: 'The changes people may make in your systems, each tried in a sandbox and undone before it is offered.', stages: [5], checks: ['action_types_decided'] },
  { title: 'Apps', does: 'Apps, object pages and dashboards for the people who do the work.', stages: [6], checks: ['app_published'] },
  { title: 'Checks and detectors', does: 'Crons that tell people when something needs them, and detectors that find what goes wrong.', stages: [7], checks: ['crons_and_detectors_decided'] },
  { title: 'Simulations', does: 'How your systems depend on each other, to test changes before making them. The only step you may skip.', stages: [8], checks: ['edges_decided'], optional: true },
  { title: 'Hand-over', does: 'Everything it made, with who accepted it, handed to you. It can keep watching your systems afterwards.', stages: [9], checks: ['handover_accepted'] },
];

const stepOf = (stageNumber: number): number => STEPS.findIndex((s) => s.stages.includes(stageNumber));

/** The latest attempt at each stage. */
const latestStages = (stages: readonly Stage[]): Map<number, Stage> => {
  const out = new Map<number, Stage>();
  for (const s of stages) if ((out.get(s.stageNumber)?.attempt ?? 0) <= s.attempt) out.set(s.stageNumber, s);
  return out;
};

type StepState = 'done' | 'skipped' | 'working' | 'held' | 'waiting' | 'failed' | 'stopped' | 'not_started';
const STEP_STATE: Record<StepState, { label: string; tone: 'ok' | 'warn' | 'danger' | 'neutral' | 'info' }> = {
  done: { label: 'Done', tone: 'ok' }, skipped: { label: 'Skipped', tone: 'neutral' }, working: { label: 'In progress', tone: 'info' },
  held: { label: 'Waiting on a check below', tone: 'warn' },
  waiting: { label: 'Waiting for its owner to sign it off', tone: 'warn' }, failed: { label: 'Stopped on a problem', tone: 'danger' },
  stopped: { label: 'Stopped', tone: 'neutral' }, not_started: { label: 'Not started', tone: 'neutral' },
};

function stepState(step: (typeof STEPS)[number], stages: Map<number, Stage>, current: number): StepState {
  const all = step.stages.map((n) => stages.get(n));
  if (all.every((s) => s?.status === 'passed')) {
    return all.some((s) => s!.exitCriteria.some((c) => (c as { skipped?: boolean }).skipped === true)) ? 'skipped' : 'done';
  }
  if (!step.stages.includes(current)) return 'not_started';
  const now = stages.get(current);
  if (now === undefined) return 'not_started';
  if (now.status === 'awaiting_confirmation') return 'waiting';
  if (now.status === 'failed') return 'failed';
  if (now.status === 'stopped') return 'stopped';
  // ENG-770: a check found not met is waiting on someone or something: said so, never "in progress".
  return now.exitCriteria.some((c) => c.met === false) ? 'held' : 'working';
}

/** ENG-770: where to act on a check that is not met yet: a place in Silo, or one of this work's own tabs. */
const CHECK_ACTION: Record<string, { label: string; href?: string; tab?: string }> = {
  connection_ready: { label: 'Connect a system', href: '/connect/connections/?new=1' },
  survey_decided: { label: 'Choose which systems it works on', tab: 'proposals' },
  scope_confirmed: { label: 'Choose which systems it works on', tab: 'proposals' },
  in_scope_verified: { label: 'See your connections', href: '/connect/connections/' },
  ontology_decided: { label: 'Decide its proposals', tab: 'proposals' },
  resolution_decided: { label: 'Decide its proposals', tab: 'proposals' },
  action_types_decided: { label: 'Decide its proposals', tab: 'proposals' },
  app_published: { label: 'Open its apps', href: '/studio/library/?kind=app' },
  crons_and_detectors_decided: { label: 'Decide its proposals', tab: 'proposals' },
  edges_decided: { label: 'Decide its proposals', tab: 'proposals' },
};

/** Where it is, in words: "Step 2 of 6, Actions". */
const whereItIs = (currentStage: number): string => {
  const i = stepOf(currentStage);
  return i < 0 ? '' : `Step ${i + 1} of ${STEPS.length}, ${STEPS[i]!.title}`;
};

const CRUMBS = [{ label: 'Apps and tools' }, { label: 'AI engineer', href: '/studio/engineer/' }];

const pounds = (amount: string): string => `£${Number(amount).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The organisation's monthly limit for its AI engineer, as a line; readable by those who see its work or billing. */
function MonthLine({ month, settings }: { month: Engagement['month']; settings?: Settings | undefined }) {
  return (
    <span>
      {pounds(month.spent)} of {pounds(month.limit)}{month.reached ? ', used up' : ''}
      {settings?.mayChangeLimit === true ? <> · <Link href="/settings/tokens/">Change the limit</Link></> : null}
    </span>
  );
}

// ----------------------------------------------------------------------------- start

function StartDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const say = useToast();
  const people = useDirectory();
  const [, set] = useParams();
  const scopes = useQuery('listMyPermittedScopes', { query: { permission: 'fde.engage' } });
  const settings = useQuery('readAiEngineerSettings', {});
  const start = useMutation('startEngagement', { invalidates: ['listEngagements', 'readAiEngineerSettings'] });
  const [name, setName] = useState('');
  const [goals, setGoals] = useState('');
  const [scopeId, setScopeId] = useState('');
  const s = settings.data;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const r = await start.run({ body: { name: name.trim(), goals: goals.trim(), ...(scopeId !== '' ? { scopeId } : {}) } });
    if (r.ok) {
      say('Started: it checks your systems first, then asks you anything it cannot settle');
      set({ new: undefined, engagement: r.data.id, tab: 'overview' }, { push: true });
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Give the AI engineer something to build or improve" size="lg" busy={start.pending}
      description="It proposes; your people accept each piece. Nothing changes in your systems until someone does, and anyone allowed can stop it at once.">
      <form onSubmit={submit} className={styles.form}>
        <TextField label="Name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} data-autofocus
          placeholder="For example: Late orders" error={fieldError(start.error, 'name')} />
        <TextArea label="What should it build or improve?" required rows={5} value={goals} onChange={(e) => setGoals(e.target.value)}
          hint="In your own words: what people do now, what goes wrong, and what good looks like. It reads your words and your systems' names, never your records."
          error={fieldError(start.error, 'goals')} />
        {(scopes.data?.scopes.length ?? 0) > 1 ? (
          <SelectField label="Only for this team (optional)" value={scopeId} onChange={(e) => setScopeId(e.target.value)} placeholder="The whole organisation"
            options={(scopes.data?.scopes ?? []).map((x) => ({ value: x.id, label: x.name }))} />
        ) : null}
        <ul className={styles.plainList}>
          <li>You own it: you sign off each step, and can hand that to someone else.</li>
          {s !== undefined ? <li>{KIND_SAID[s.kind]}{s.kind === 'regulated' && s.complianceOfficerMembershipId !== null ? ` (${people.nameOf(s.complianceOfficerMembershipId)})` : ''}.</li> : null}
          {s !== undefined ? <li>Paid from your organisation's plan, within the AI engineer's monthly limit. Used this month: <MonthLine month={s.month} settings={s} />.</li> : null}
        </ul>
        {s?.month.reached === true ? (
          <Banner tone="warn" title="This month's limit is used">
            It starts again on the 1st.{s.mayChangeLimit ? ' You can raise it under Settings › Tokens and allowances.' : ' Ask an administrator to raise it under Settings › Tokens and allowances.'}
          </Banner>
        ) : null}
        {start.error !== undefined && ['name', 'goals'].every((f) => fieldError(start.error, f) === undefined) ? <ErrorMessage error={start.error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={start.pending}>Cancel</Button>
          <Button type="submit" variant="primary" pending={start.pending} blocked={start.blocked}
            disabled={name.trim() === '' || goals.trim() === '' || s?.month.reached === true}>Start</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

// ----------------------------------------------------------------------------- overview

/** How fast it works: its rate limits. A deployment engineer may only lower them. */
function PaceDialog({ engagement, open, onClose }: { engagement: Engagement; open: boolean; onClose: () => void }) {
  const say = useToast();
  const set = useMutation('setEngagementLimits', { invalidates: ['listEngagements'] });
  const [limits, setLimits] = useState<Record<keyof Limits, string>>(() => Object.fromEntries(Object.entries(engagement.rateLimits).map(([k, v]) => [k, String(v)])) as Record<keyof Limits, string>);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const r = await set.run({ params: { engagementId: engagement.id }, body: {
      rateLimits: Object.fromEntries(Object.entries(limits).map(([k, v]) => [k, Number(v)])) as Limits,
    } });
    if (r.ok) {
      say('Saved: it keeps within these from its next step');
      onClose();
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="How fast it works" size="md" busy={set.pending}
      description="Its spending is held by the organisation's monthly limit (Settings › Tokens and allowances). These set its pace. A deployment engineer may only lower them.">
      <form onSubmit={submit} className={styles.form}>
        <div className={styles.split}>
          {(Object.keys(LIMIT) as (keyof Limits)[]).map((k) => (
            <TextField key={k} label={LIMIT[k]} type="number" min={1} value={limits[k]} onChange={(e) => setLimits({ ...limits, [k]: e.target.value })} />
          ))}
        </div>
        {set.error !== undefined ? <ErrorMessage error={set.error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={set.pending}>Cancel</Button>
          <Button type="submit" variant="primary" pending={set.pending} blocked={set.blocked}>Save</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function PeopleDialog({ engagement, open, onClose }: { engagement: Engagement; open: boolean; onClose: () => void }) {
  const say = useToast();
  const people = useDirectory();
  const owner = useMutation('nameFdeEngagementOwner', { invalidates: ['listEngagements'] });
  const assign = useMutation('assignFdeEngineer', { invalidates: ['listEngagements'] });
  const remove = useMutation('removeFdeEngineer', { invalidates: ['listEngagements'] });
  const [ownerId, setOwnerId] = useState(engagement.ownerMembershipId);
  const [engineerId, setEngineerId] = useState(engagement.supervisingEngineerMembershipId ?? '');
  const members = people.members.filter((m) => m.status === 'active').map((m) => ({ value: m.membershipId, label: m.displayName }));
  const error = owner.error ?? assign.error ?? remove.error;
  return (
    <Dialog open={open} onClose={onClose} title="Who is responsible" size="md" busy={owner.pending || assign.pending || remove.pending}>
      <div className={styles.form}>
        <SelectField label="Owner" value={ownerId} onChange={(e) => setOwnerId(e.target.value)} options={members}
          hint="Signs off each step. Never the supervising engineer." />
        <FormActions>
          <Button pending={owner.pending} blocked={owner.blocked} disabled={ownerId === engagement.ownerMembershipId} onClick={async () => {
            const r = await owner.run({ params: { engagementId: engagement.id }, body: { membershipId: ownerId } });
            if (r.ok) say(`${people.nameOf(ownerId)} owns it now, and signs off its steps`);
          }}>Make them the owner</Button>
        </FormActions>
        <SelectField label="Supervising deployment engineer" value={engineerId} onChange={(e) => setEngineerId(e.target.value)} options={members} placeholder="None"
          hint="Facilitates sessions, raises and resolves escalations, decides technical proposals and may lower limits." />
        <FormActions>
          {engagement.supervisingEngineerMembershipId !== null ? <Button variant="ghost" pending={remove.pending} blocked={remove.blocked} onClick={async () => {
            const r = await remove.run({ params: { engagementId: engagement.id } });
            if (r.ok) {
              setEngineerId('');
              say('Engineer removed');
            }
          }}>Remove the engineer</Button> : null}
          <Button pending={assign.pending} blocked={assign.blocked} disabled={engineerId === '' || engineerId === engagement.supervisingEngineerMembershipId} onClick={async () => {
            const r = await assign.run({ params: { engagementId: engagement.id }, body: { membershipId: engineerId } });
            if (r.ok) say(`${people.nameOf(engineerId)} supervises the engagement`);
          }}>Assign</Button>
        </FormActions>
        {error !== undefined ? <ErrorMessage error={error} /> : null}
      </div>
    </Dialog>
  );
}

function Overview({ engagement, onPeople }: { engagement: Engagement; onPeople: () => void }) {
  const say = useToast();
  const people = useDirectory();
  const workspace = useWorkspace();
  const permits = usePermits();
  const settings = useQuery('readAiEngineerSettings', {});
  const confirm = useMutation('confirmStageExit', { invalidates: ['listEngagements'] });
  const owner = engagement.ownerMembershipId === workspace.session.membershipId;
  const ownerName = people.nameOf(engagement.ownerMembershipId);
  const stages = latestStages(engagement.stages);
  const notOwner = owner ? undefined : `Only ${ownerName}, its owner, signs off a step`;
  const signOff = async (stageNumber: number, skip: boolean) => {
    const r = await confirm.run({ params: { engagementId: engagement.id, stageNumber }, body: skip ? { skip: true } : {} });
    if (r.ok) say(skip ? 'Simulations skipped: it goes on to the hand-over' : 'Signed off: it goes on to the next step');
  };
  return (
    <div className={styles.stack} data-grow-host="">
      {engagement.status === 'stopped' ? <Banner tone="danger" title="Stopped">{engagement.stopReason ?? 'Every AI worker was stopped.'} <Time value={engagement.stoppedAt} /></Banner> : null}
      {engagement.status === 'paused' && engagement.month.reached ? (
        <Banner tone="warn" title="Paused: this month's limit is used">
          The AI engineer has used {pounds(engagement.month.spent)} of its {pounds(engagement.month.limit)} monthly limit. It starts again on the 1st;
          {settings.data?.mayChangeLimit === true ? <> you can <Link href="/settings/tokens/">raise the limit</Link> and resume it now.</> : ' an administrator can raise the limit under Settings › Tokens and allowances.'}
        </Banner>
      ) : engagement.status === 'paused' ? <Banner tone="warn" title="Paused">No new task starts until it is resumed.</Banner> : null}
      {engagement.openEscalations > 0 ? <Banner tone="warn" title={plural(engagement.openEscalations, 'escalation')}>Open: see Escalations.</Banner> : null}
      <Properties columns={3} items={[
        ['Owner', <span key="o" className={styles.row}>{ownerName}{permits('nameFdeEngagementOwner') === undefined && (engagement.status === 'active' || engagement.status === 'paused')
          ? <Button size="sm" variant="ghost" onClick={onPeople}>Hand it to someone else</Button> : null}</span>],
        ['Where it is', engagement.status === 'handed_over' ? 'Handed over' : whereItIs(engagement.currentStage)],
        ['Started', <Time key="s" value={engagement.startedAt} />],
        ['Kind', KIND_SAID[engagement.engagementClass]],
        ['This month', <MonthLine key="m" month={engagement.month} settings={settings.data} />],
        ['Waiting for a decision', plural(engagement.proposals.pending ?? 0, 'proposal')],
      ]} />
      <Panel>
        <h3 className={styles.subheading}>What it is to build or improve</h3>
        <p className={styles.muted}>{engagement.goals}</p>
      </Panel>
      <Section title="Steps" description={`It works through these in order, and cannot skip one. Each ends only when its checks are met, then ${ownerName} signs it off. The first step's checks pass on their own as Silo checks your systems.`}>
        <ol className={styles.steps} aria-label="Steps, in order">
          {STEPS.map((step, i) => {
            const state = stepState(step, stages, engagement.currentStage);
            const last = stages.get(step.stages[step.stages.length - 1]!);
            const current = step.stages.includes(engagement.currentStage) ? stages.get(engagement.currentStage) : undefined;
            const met = new Map(step.stages.flatMap((n) => stages.get(n)?.exitCriteria ?? []).map((c) => [c.criterion, c.met]));
            const live = engagement.status === 'active';
            return (
              <li key={step.title}>
                <Panel>
                  <div className={styles.next}>
                    <div>
                      <h3 className={styles.subheading}>{i + 1}. {step.title}{step.optional === true ? <span className={styles.muted}> (optional)</span> : null}</h3>
                      <p className={styles.muted}>{step.does}</p>
                      <Status tone={STEP_STATE[state].tone}>{STEP_STATE[state].label}</Status>
                      {current !== undefined && current.attempt > 1 ? <span className={styles.muted}> Attempt {current.attempt}</span> : null}
                    </div>
                    {live && state === 'waiting' && current !== undefined ? (
                      <span className={styles.row}>
                        {step.optional === true ? <Button variant="ghost" blocked={confirm.blocked ?? notOwner} onClick={() => void signOff(current.stageNumber, true)}>Skip it</Button> : null}
                        <Button variant="primary" pending={confirm.pending} blocked={confirm.blocked ?? notOwner} onClick={() => void signOff(current.stageNumber, false)}>Sign it off</Button>
                      </span>
                    ) : live && step.optional === true && state === 'working' && current !== undefined ? (
                      <Button variant="ghost" blocked={confirm.blocked ?? notOwner} onClick={() => void signOff(current.stageNumber, true)}>Skip it</Button>
                    ) : null}
                  </div>
                  <ul className={styles.plainList}>
                    {step.checks.map((c) => {
                      const m = met.get(c);
                      // Met, not yet, being checked (its step has begun), or not reached.
                      return <li key={c}><Status tone={m === true ? 'ok' : m === false ? 'warn' : 'neutral'}>{CHECK[c] ?? c}{m === true ? '' : m === false ? ': not yet' : m === null ? ': being checked' : ''}</Status></li>;
                    })}
                  </ul>
                  {state === 'held' ? (
                    <span className={styles.row}>
                      {[...new Map(step.checks.filter((c) => met.get(c) === false && CHECK_ACTION[c] !== undefined).map((c) => [CHECK_ACTION[c]!.label, CHECK_ACTION[c]!])).values()].map((a) => (
                        <LinkButton key={a.label} size="sm" variant="primary"
                          href={a.href ?? hrefWith('/studio/engineer/', { engagement: engagement.id, tab: a.tab })}>{a.label}</LinkButton>
                      ))}
                    </span>
                  ) : null}
                  {state === 'done' && last?.exitConfirmedBy != null ? <p className={styles.muted}>Signed off by {people.nameOf(last.exitConfirmedBy)}, <Time value={last.exitedAt} /></p> : null}
                  {state === 'failed' && current?.failureDetail != null ? <p className={styles.muted}>It stopped here; Silo support is told when a step keeps failing. Try it again from Systems and tasks once the cause is fixed.</p> : null}
                </Panel>
              </li>
            );
          })}
        </ol>
        {confirm.error !== undefined ? <ErrorMessage error={confirm.error} /> : null}
      </Section>
      <Section title="Its AI workers" description="One per role, each with only the tools that role needs. They do the work; only your people approve it.">
        <DataTable label="AI workers" rows={engagement.principals} rowKey={(p) => p.id} dense columns={[
          { id: 'role', header: 'Role', primary: true, cell: (p) => p.role },
          { id: 'tools', header: 'Tools', cell: (p) => <span className={styles.muted}>{p.toolPermissions.join(', ')}</span> },
          { id: 'state', header: 'State', width: 'sm', cell: (p) => (p.revokedAt === null ? <Badge tone="ok">Active</Badge> : <Badge>Revoked</Badge>) },
        ]} />
      </Section>
    </div>
  );
}

// ----------------------------------------------------------------------------- systems and tasks

function AddSystemDialog({ engagement, open, onClose }: { engagement: Engagement; open: boolean; onClose: () => void }) {
  const say = useToast();
  const add = useMutation('addFdeSystem', { invalidates: ['listFdeSystems'] });
  const owning = useOwningScope();
  const [name, setName] = useState('');
  const [provider, setProvider] = useState('');
  const [kind, setKind] = useState<'openapi' | 'url' | 'text' | 'wsdl' | 'graphql' | 'odata'>('url');
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const scope = await owning.resolve();
    if (scope === undefined) return;
    const documentation = kind === 'url' ? { kind, url: url.trim() } as const : kind === 'text' ? { kind, title: name.trim(), text } as const : { kind, text } as const;
    const r = await add.run({ params: { engagementId: engagement.id }, body: {
      name: name.trim(), provider: provider.trim(), slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63) || 'system',
      documentation, owningScopeId: scope, ...(baseUrl.trim() !== '' ? { baseUrl: baseUrl.trim() } : {}),
    } });
    if (r.ok) {
      say('Listed: its integration worker writes a connector for it');
      onClose();
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="A system to onboard" size="lg" busy={add.pending}
      description="Give it the system's documentation. It drafts a connector and a connection, which waits for the system's owner to give its credential.">
      <form onSubmit={submit} className={styles.form}>
        <div className={styles.split}>
          <TextField label="System" required value={name} onChange={(e) => setName(e.target.value)} data-autofocus />
          <TextField label="Made by" required value={provider} onChange={(e) => setProvider(e.target.value)} />
        </div>
        <SelectField label="Documentation" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} options={[
          { value: 'url', label: 'Its address' }, { value: 'openapi', label: 'An OpenAPI description' }, { value: 'text', label: 'Documentation, pasted' },
          { value: 'wsdl', label: 'A WSDL' }, { value: 'graphql', label: 'A GraphQL schema' }, { value: 'odata', label: 'An OData $metadata document' },
        ]} />
        {kind === 'url' ? <TextField label="Address" type="url" required value={url} onChange={(e) => setUrl(e.target.value)} />
          : <TextArea label="Paste it here" required rows={8} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />}
        <TextField label="The system's address (optional)" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://" />
        {owning.field}
        {add.error !== undefined ? <ErrorMessage error={add.error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={add.pending}>Cancel</Button>
          <Button type="submit" variant="primary" pending={add.pending || owning.pending} blocked={add.blocked}
            disabled={name.trim() === '' || provider.trim() === '' || !owning.ready || (kind === 'url' ? url.trim() === '' : text.trim() === '')}>List it</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function Systems({ engagement }: { engagement: Engagement }) {
  const say = useToast();
  const people = useDirectory();
  const list = useQuery('listFdeSystems', { params: { engagementId: engagement.id } });
  const tasks = useQuery('listFdeTasks', { params: { engagementId: engagement.id } });
  const withdraw = useMutation('withdrawFdeSystem', { invalidates: ['listFdeSystems'] });
  const blocked = useBlocked('addFdeSystem');
  const [adding, setAdding] = useState(false);
  useRefreshWhile((tasks.data?.tasks ?? []).some((t) => t.status === 'running' || t.status === 'queued'), tasks.refetch, 5000);
  return (
    <div className={styles.stack} data-grow-host="">
      <Section title="Systems in scope" actions={<Button icon="plus" blocked={blocked} onClick={() => setAdding(true)}>List a system</Button>}>
        <QueryView query={list} what="Systems" isEmpty={(d) => d.systems.length === 0}
          empty={<EmptyState icon="plug" title="No system listed">List the systems it should onboard, with their documentation.</EmptyState>}>
          {(d) => (
            <DataTable label="Systems" rows={d.systems} rowKey={(s) => s.id} columns={[
              { id: 'name', header: 'System', primary: true, cell: (s) => <span className={styles.stackTight}>{s.name}<span className={styles.muted}>{s.provider}</span></span> },
              { id: 'state', header: 'State', width: 'md', cell: (s) => (s.status === 'withdrawn' ? <Badge>Withdrawn</Badge> : s.awaitingCredential ? <Badge tone="warn">Waiting for its credential</Badge>
                : s.status === 'drafted' ? <Badge tone="ok">Drafted</Badge> : <Badge tone="info">Listed</Badge>) },
              { id: 'connection', header: 'Connection', width: 'md', cell: (s) => (s.connectionId === null ? '—' : <Link href={hrefWith('/connect/connections/', { connection: s.connectionId, tab: 'setup' })}>
                {s.awaitingCredential ? 'Give its credential' : 'Open'}</Link>) },
              { id: 'by', header: 'Listed', width: 'md', cell: (s) => <span>{people.nameOf(s.listedBy)}, <Time value={s.listedAt} /></span> },
              { id: 'act', header: <span className="visually-hidden">Withdraw</span>, width: 'sm', align: 'end', cell: (s) => (s.status === 'withdrawn' ? null
                : <Button size="sm" variant="ghost" blocked={withdraw.blocked} onClick={async () => {
                  const r = await withdraw.run({ params: { engagementId: engagement.id, systemId: s.id } });
                  if (r.ok) say(`${s.name} withdrawn from the engagement`);
                }}>Withdraw</Button>) },
            ]} />
          )}
        </QueryView>
        {withdraw.error !== undefined ? <ErrorMessage error={withdraw.error} /> : null}
      </Section>
      <Section title="Tasks" description="What its AI workers have done and are doing: what each worked on, how much and at what cost, never your data.">
        <QueryView query={tasks} what="Tasks" isEmpty={(d) => d.tasks.length === 0} empty={<EmptyNote>No task yet.</EmptyNote>}>
          {(d) => (
            <DataTable label="Tasks" rows={d.tasks} rowKey={(t) => t.id} dense columns={[
              { id: 'kind', header: 'Task', primary: true, cell: (t) => <span className={styles.stackTight}>{t.kind.replaceAll('_', ' ')}<span className={styles.muted}>{STEPS[stepOf(t.stageNumber)]?.title}, {t.role}</span></span> },
              { id: 'state', header: 'State', width: 'md', cell: (t) => <Status tone={t.status === 'succeeded' ? 'ok' : t.status === 'failed' ? 'danger' : t.status === 'running' ? 'info' : 'neutral'}>
                {t.status}{t.errorSemantic !== null ? `: ${t.errorSemantic.replaceAll('_', ' ')}` : ''}</Status> },
              { id: 'tries', header: 'Attempts', width: 'xs', align: 'end', cell: (t) => `${t.attempts}/${t.maxAttempts}` },
              { id: 'tokens', header: 'Tokens', width: 'sm', align: 'end', cell: (t) => formatNumber(Number(t.tokensConsumed)) },
              { id: 'cost', header: 'Cost', width: 'sm', align: 'end', cell: (t) => `£${t.providerCost}` },
              { id: 'connection', header: 'Connection', width: 'sm', cell: (t) => (t.connectionId === null ? '—' : <Link href={connectionHref(t.connectionId)}>Open</Link>) },
              { id: 'at', header: 'Created', width: 'sm', cell: (t) => <Time value={t.createdAt} /> },
            ]} />
          )}
        </QueryView>
      </Section>
      {adding ? <AddSystemDialog engagement={engagement} open onClose={() => setAdding(false)} /> : null}
    </div>
  );
}

// ----------------------------------------------------------------------------- proposals and sessions

function ProposalDetail({ proposalId, onClose }: { proposalId: string; onClose: () => void }) {
  const say = useToast();
  const people = useDirectory();
  const read = useQuery('getFdeProposal', { params: { proposalId } });
  const decide = useMutation('decideFdeProposal', { invalidates: ['listFdeProposals', 'listEngagements'] });
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const [reason, setReason] = useState<NonNullable<Input<'decideFdeProposal'>['body']['reason']>>('not_needed');
  const [note, setNote] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const p = read.data;
  if (p === undefined) return <Dialog open onClose={onClose} drawer title="Proposal">{read.status === 'error' ? <ErrorMessage error={read.error} onRetry={read.refetch} /> : <Loading label="Reading the proposal" />}</Dialog>;
  let edits: Record<string, unknown> | undefined;
  let editProblem: string | undefined;
  if (editing !== undefined) {
    try {
      const parsed: unknown = JSON.parse(editing);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) editProblem = 'Write an object';
      else edits = parsed as Record<string, unknown>;
    } catch (e) {
      editProblem = (e as Error).message;
    }
  }
  const run = async (body: Input<'decideFdeProposal'>['body'], message: string) => {
    const r = await decide.run({ params: { proposalId }, body });
    if (r.ok) say(message);
    return r;
  };
  return (
    <Dialog open onClose={onClose} drawer title={`${KIND[p.kind]}, ${STEPS[stepOf(p.stageNumber)]?.title ?? ''}`} busy={decide.pending}
      description={<span className={styles.row}><Badge tone={BAND[p.confidenceBand]}>{p.confidenceBand} confidence ({Math.round(Number(p.confidence) * 100)}%)</Badge><span>{PROPOSAL_STATE[p.status]}</span></span>}>
      <div className={styles.stack} data-grow-host="">
        <Properties columns={1} items={[
          ['Needs', p.requiredPermission],
          p.markings.length > 0 ? ['Markings', p.markings.join(', ')] : null,
          ['Assigned to', p.assignedMembershipId === null ? 'Anyone who may decide it' : people.nameOf(p.assignedMembershipId)],
          p.decidedAt !== null ? ['Decided', <span key="d">{people.nameOf(p.decidedBy)}, <Time value={p.decidedAt} /></span>] : null,
          p.rejectionReason !== null ? ['Why rejected', p.rejectionReason.replaceAll('_', ' ')] : null,
        ]} />
        <Section title="What it proposes">
          {editing === undefined ? <pre className={styles.code}>{JSON.stringify(p.payload, null, 2)}</pre>
            : <TextArea label="Your changes (JSON)" rows={12} spellCheck={false} value={editing} onChange={(e) => setEditing(e.target.value)} error={editProblem}
              hint="Change only the fields you would correct; the difference is recorded with your decision." />}
        </Section>
        <Section title="Evidence">
          <ul className={styles.plainList}>{p.evidence.map((e, i) => <li key={i}><strong>{e.type.replaceAll('_', ' ')}</strong> <span className={styles.muted}>{JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => k !== 'type'))).slice(0, 240)}</span></li>)}</ul>
        </Section>
        {Object.keys(p.verification).length > 0 ? <Section title="How it was checked"><pre className={styles.code}>{JSON.stringify(p.verification, null, 2)}</pre></Section> : null}
        {p.status === 'pending' ? (
          <>
            {decide.error !== undefined ? <ErrorMessage error={decide.error} /> : null}
            <div className={styles.row}>
              <Button variant="primary" pending={decide.pending} blocked={decide.blocked} disabled={editProblem !== undefined}
                onClick={() => void run({ decision: 'accept', ...(edits !== undefined ? { edits: edits as never } : {}) }, edits !== undefined ? 'Accepted with your changes' : 'Accepted')}>
                {editing === undefined ? 'Accept' : 'Accept with changes'}
              </Button>
              {editing === undefined ? <Button onClick={() => setEditing(JSON.stringify(p.payload, null, 2))}>Correct it</Button> : <Button variant="ghost" onClick={() => setEditing(undefined)}>Discard changes</Button>}
              <Button variant="ghost" blocked={decide.blocked} onClick={() => void run({ decision: 'defer' }, 'Deferred')}>Defer</Button>
              <Button variant="ghost" blocked={decide.blocked} onClick={() => setRejecting(true)}>Reject</Button>
            </div>
          </>
        ) : null}
      </div>
      <Dialog open={rejecting} onClose={() => setRejecting(false)} title="Reject the proposal" size="sm" busy={decide.pending}>
        <form className={styles.form} onSubmit={async (event) => {
          event.preventDefault();
          const r = await run({ decision: 'reject', reason, ...(note.trim() !== '' ? { note: note.trim() } : {}) }, 'Rejected');
          if (r.ok) setRejecting(false);
        }}>
          <SelectField label="Why" value={reason} onChange={(e) => setReason(e.target.value as typeof reason)} options={[
            { value: 'not_needed', label: 'Not needed' }, { value: 'wrong', label: 'Wrong' }, { value: 'duplicate', label: 'A duplicate' },
            { value: 'out_of_scope', label: 'Out of scope' }, { value: 'unclear', label: 'Unclear' }, { value: 'other', label: 'Something else' },
          ]} />
          <TextArea label="Note (optional)" rows={3} value={note} onChange={(e) => setNote(e.target.value)} hint="Teaches it what to propose next; never values." />
          <FormActions><Button onClick={() => setRejecting(false)}>Cancel</Button><Button type="submit" variant="danger" pending={decide.pending}>Reject</Button></FormActions>
        </form>
      </Dialog>
    </Dialog>
  );
}

function Proposals({ engagement }: { engagement: Engagement }) {
  const say = useToast();
  const people = useDirectory();
  const [params, set] = useParams();
  const status = (params.get('status') ?? 'pending') as ProposalStatus | 'all';
  const kind = params.get('kind') ?? '';
  const mine = params.get('mine') === '1';
  const list = useQuery('listFdeProposals', { params: { engagementId: engagement.id }, query: {
    ...(status === 'all' ? {} : { status }), ...(kind !== '' ? { kind: kind as Kind } : {}), ...(mine ? { mine: 'true' as const } : {}),
  } });
  const group = useMutation('acceptFdeProposalGroup', { invalidates: ['listFdeProposals', 'listEngagements'] });
  const assign = useMutation('assignFdeProposals', { invalidates: ['listFdeProposals'] });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [assignee, setAssignee] = useState('');
  const openId = params.get('proposal');
  const rows = list.data?.proposals ?? [];
  const chosen = rows.filter((p) => selected.has(p.id) && p.status === 'pending');
  return (
    <Section title="Proposals" description="Each with its evidence and how sure it is. Accept, correct, defer or reject; several of high confidence may be accepted together.">
      <Toolbar end={chosen.length > 0 ? (
        <span className={styles.row}>
          <Button variant="primary" pending={group.pending} blocked={group.blocked} onClick={async () => {
            const r = await group.run({ params: { engagementId: engagement.id }, body: { proposalIds: chosen.map((p) => p.id), count: chosen.length } });
            if (r.ok) {
              setSelected(new Set());
              say(`${plural(r.data.accepted.length, 'proposal')} accepted`);
            }
          }}>Accept {chosen.length}</Button>
          <SelectField label="Assign to" hideLabel value={assignee} onChange={(e) => setAssignee(e.target.value)} placeholder="Assign to…"
            options={people.members.filter((m) => m.status === 'active').map((m) => ({ value: m.membershipId, label: m.displayName }))} />
          <Button pending={assign.pending} blocked={assign.blocked} disabled={assignee === ''} onClick={async () => {
            const r = await assign.run({ params: { engagementId: engagement.id }, body: { proposalIds: chosen.map((p) => p.id), membershipId: assignee } });
            if (r.ok) say(`${plural(r.data.assigned, 'proposal')} assigned to ${people.nameOf(assignee)}`);
          }}>Assign</Button>
        </span>
      ) : undefined}>
        <SelectField label="State" hideLabel value={status} onChange={(e) => set({ status: e.target.value === 'pending' ? undefined : e.target.value })}
          options={[...(Object.keys(PROPOSAL_STATE) as ProposalStatus[]).map((s) => ({ value: s, label: PROPOSAL_STATE[s] })), { value: 'all', label: 'All' }]} />
        <SelectField label="Kind" hideLabel value={kind} onChange={(e) => set({ kind: e.target.value })} placeholder="Every kind"
          options={(Object.keys(KIND) as Kind[]).map((k) => ({ value: k, label: KIND[k] }))} />
        <Checkbox label="Assigned to me" checked={mine} onChange={() => set({ mine: mine ? undefined : '1' })} />
      </Toolbar>
      {group.error !== undefined ? <ErrorMessage error={group.error} /> : null}
      {assign.error !== undefined ? <ErrorMessage error={assign.error} /> : null}
      <QueryView query={list} what="Proposals" isEmpty={(d) => d.proposals.length === 0} empty={<EmptyState icon="success" title="Nothing here">No proposal matches.</EmptyState>}>
        {(d) => (
          <DataTable label="Proposals" rows={d.proposals} rowKey={(p) => p.id} selection={status === 'pending' ? { selected, onChange: setSelected } : undefined}
            rowHref={(p) => hrefWith('/studio/engineer/', { engagement: engagement.id, tab: 'proposals', proposal: p.id, status: params.get('status'), kind: kind || undefined })} columns={[
              { id: 'kind', header: 'Proposal', primary: true, cell: (p: Proposal) => <span className={styles.stackTight}>{KIND[p.kind]}<span className={styles.muted}>
                {String(p.payload['apiName'] ?? p.payload['name'] ?? p.payload['displayName'] ?? '')}</span></span> },
              { id: 'stage', header: 'Step', width: 'sm', cell: (p) => STEPS[stepOf(p.stageNumber)]?.title ?? '' },
              { id: 'band', header: 'Confidence', width: 'sm', sortValue: (p) => Number(p.confidence), cell: (p) => <Badge tone={BAND[p.confidenceBand]}>{p.confidenceBand}</Badge> },
              { id: 'needs', header: 'Needs', width: 'md', cell: (p) => <span className={styles.mono}>{p.requiredPermission}</span> },
              { id: 'assigned', header: 'Assigned', width: 'md', cell: (p) => (p.assignedMembershipId === null ? '—' : people.nameOf(p.assignedMembershipId)) },
              { id: 'state', header: 'State', width: 'sm', cell: (p) => PROPOSAL_STATE[p.status] },
            ]} />
        )}
      </QueryView>
      {openId !== null ? <ProposalDetail key={openId} proposalId={openId} onClose={() => set({ proposal: undefined })} /> : null}
    </Section>
  );
}

function Sessions({ engagement }: { engagement: Engagement }) {
  const say = useToast();
  const people = useDirectory();
  const list = useQuery('listFdeSessions', { params: { engagementId: engagement.id } });
  const start = useMutation('startFdeSession', { invalidates: ['listFdeSessions'] });
  const end = useMutation('endFdeSession', { invalidates: ['listFdeSessions'] });
  const [starting, setStarting] = useState(false);
  const [mode, setMode] = useState<'queue' | 'workshop'>('workshop');
  const [participants, setParticipants] = useState<Set<string>>(new Set());
  return (
    <Section title="Confirmation sessions" description="Work through the current step's waiting proposals in order: object types before links, links before resolution, each group by confidence."
      actions={<Button icon="play" blocked={start.blocked} onClick={() => setStarting(true)}>Start a session</Button>}>
      <QueryView query={list} what="Sessions" isEmpty={(d) => d.sessions.length === 0} empty={<EmptyNote>No session yet.</EmptyNote>}>
        {(d) => (
          <DataTable label="Sessions" rows={d.sessions} rowKey={(s) => s.id} columns={[
            { id: 'started', header: 'Started', primary: true, cell: (s) => (s.startedAt === null ? 'Scheduled' : <Time value={s.startedAt} exact />) },
            { id: 'mode', header: 'Kind', width: 'sm', cell: (s) => (s.mode === 'workshop' ? `Workshop, led by ${people.nameOf(s.facilitatorMembershipId)}` : 'Queue') },
            { id: 'stage', header: 'Step', width: 'sm', cell: (s) => STEPS[stepOf(s.stageNumber)]?.title ?? '' },
            { id: 'agenda', header: 'Agenda', cell: (s) => <span className={styles.muted}>{plural(s.agenda.length, 'group')}, {plural(s.counts.presented, 'proposal')}</span> },
            { id: 'done', header: 'Decided', cell: (s) => `${s.counts.accepted} accepted, ${s.counts.edited} edited, ${s.counts.rejected} rejected, ${s.counts.deferred} deferred` },
            { id: 'end', header: <span className="visually-hidden">End</span>, width: 'sm', align: 'end', cell: (s) => (s.endedAt !== null ? <Badge>Ended</Badge>
              : <Button size="sm" pending={end.pending} blocked={end.blocked} onClick={async () => {
                const r = await end.run({ params: { sessionId: s.id } });
                if (r.ok) say('Session ended');
              }}>End</Button>) },
          ]} />
        )}
      </QueryView>
      {end.error !== undefined ? <ErrorMessage error={end.error} /> : null}
      <Dialog open={starting} onClose={() => setStarting(false)} title="Start a session" size="md" busy={start.pending}>
        <form className={styles.form} onSubmit={async (event) => {
          event.preventDefault();
          const r = await start.run({ params: { engagementId: engagement.id }, body: { mode, participantMembershipIds: [...participants] } });
          if (r.ok) {
            setStarting(false);
            say(`Session started with ${plural(r.data.counts.presented, 'proposal')}`);
          }
        }}>
          <RadioGroup name="mode" label="Kind" value={mode} onChange={setMode} options={[
            { value: 'workshop', label: 'A workshop', hint: 'You lead it, with the people deciding together.' },
            { value: 'queue', label: 'A queue', hint: 'Each person decides on their own.' },
          ]} />
          <fieldset className={styles.choices}>
            <legend>Who takes part</legend>
            {people.members.filter((m) => m.status === 'active').map((m) => (
              <Checkbox key={m.membershipId} label={m.displayName} checked={participants.has(m.membershipId)} onChange={() => {
                const next = new Set(participants);
                if (next.has(m.membershipId)) next.delete(m.membershipId);
                else next.add(m.membershipId);
                setParticipants(next);
              }} />
            ))}
          </fieldset>
          {start.error !== undefined ? <ErrorMessage error={start.error} /> : null}
          <FormActions><Button onClick={() => setStarting(false)}>Cancel</Button><Button type="submit" variant="primary" pending={start.pending} disabled={participants.size === 0}>Start</Button></FormActions>
        </form>
      </Dialog>
    </Section>
  );
}

// ----------------------------------------------------------------------------- escalations, cost and hand-over

function Escalations({ engagement }: { engagement: Engagement }) {
  const say = useToast();
  const people = useDirectory();
  const list = useQuery('listFdeEscalations', { params: { engagementId: engagement.id } });
  const raise = useMutation('raiseFdeEscalation', { invalidates: ['listFdeEscalations', 'listEngagements'] });
  const resolve = useMutation('resolveFdeEscalation', { invalidates: ['listFdeEscalations', 'listEngagements'] });
  // ENG-764: an escalation is about a proposal or a task (the server holds it to one): the person says which.
  const proposals = useQuery('listFdeProposals', { params: { engagementId: engagement.id }, query: {} });
  const tasks = useQuery('listFdeTasks', { params: { engagementId: engagement.id } });
  const subjects = [
    ...(proposals.data?.proposals ?? []).map((p) => ({
      // Named as the Proposals tab names it, so two of a kind are told apart.
      value: `proposal:${p.id}`, label: `${KIND[p.kind]}${((n) => (n === '' ? '' : `: ${n}`))(String(p.payload['apiName'] ?? p.payload['name'] ?? p.payload['displayName'] ?? ''))}`
        + ` (${PROPOSAL_STATE[p.status].toLowerCase()})${STEPS[stepOf(p.stageNumber)] === undefined ? '' : `, ${STEPS[stepOf(p.stageNumber)]!.title}`}`,
    })),
    ...(tasks.data?.tasks ?? []).filter((t) => t.status === 'failed' || t.status === 'partial').map((t) => ({
      value: `task:${t.id}`, label: `A ${t.status === 'failed' ? 'failed' : 'part-done'} task: ${t.kind.replaceAll('_', ' ')}`,
    })),
  ];
  const [about, setAbout] = useState('');
  const chosen = subjects.find((x) => x.value === about) ?? subjects[0];
  const [raising, setRaising] = useState(false);
  const [cause, setCause] = useState<Escalation['cause']>('contested_ontology_decision');
  const [path, setPath] = useState<Escalation['path']>('ontology_owner');
  const [ticket, setTicket] = useState('');
  const [resolving, setResolving] = useState<Escalation | undefined>(undefined);
  const [note, setNote] = useState('');
  return (
    <Section title="Escalations" description="What it cannot settle itself, and to whom it went." actions={<Button blocked={raise.blocked} onClick={() => setRaising(true)}>Raise one</Button>}>
      <QueryView query={list} what="Escalations" isEmpty={(d) => d.escalations.length === 0} empty={<EmptyNote>None.</EmptyNote>}>
        {(d) => (
          <DataTable label="Escalations" rows={d.escalations} rowKey={(x) => x.id} columns={[
            { id: 'cause', header: 'Cause', primary: true, cell: (x) => (x.useCaseId !== null
              ? <span className={styles.stackTight}>{CAUSE[x.cause]}<Link href={hrefWith('/studio/engineer/', { engagement: engagement.id, tab: 'usecases', useCase: x.useCaseId }) as never} className={styles.muted}>Open its use case</Link></span>
              : CAUSE[x.cause]) },
            { id: 'path', header: 'To', width: 'md', cell: (x) => `${PATH[x.path]}${x.ticketRef !== null ? ` (${x.ticketRef})` : ''}` },
            { id: 'by', header: 'Raised', width: 'md', cell: (x) => <span>{x.raisedByMembershipId === null ? 'By the engagement' : people.nameOf(x.raisedByMembershipId)}, <Time value={x.createdAt} /></span> },
            { id: 'state', header: 'State', width: 'md', cell: (x) => (x.status === 'open' ? <Badge tone="warn">Open</Badge> : <span className={styles.stackTight}><Badge>Resolved</Badge><span className={styles.muted}>{x.resolutionNote}</span></span>) },
            { id: 'act', header: <span className="visually-hidden">Resolve</span>, width: 'sm', align: 'end', cell: (x) => (x.status !== 'open' ? null
              // ENG-763: closed by the compliance officer's decision on the requirement.
              : x.cause === 'regulated_requirement' ? <span className={styles.muted}>The compliance officer decides it</span>
                : <Button size="sm" blocked={resolve.blocked} onClick={() => setResolving(x)}>Resolve</Button>) },
          ]} />
        )}
      </QueryView>
      <Dialog open={raising} onClose={() => setRaising(false)} title="Raise an escalation" size="md" busy={raise.pending}>
        <form className={styles.form} onSubmit={async (event) => {
          event.preventDefault();
          if (chosen === undefined) return;
          const [kind, id] = chosen.value.split(':') as ['proposal' | 'task', string];
          const r = await raise.run({ params: { engagementId: engagement.id }, body: {
            cause, path, ...(kind === 'proposal' ? { proposalId: id } : { taskId: id }), ...(ticket.trim() !== '' ? { ticketRef: ticket.trim() } : {}),
          } });
          if (r.ok) {
            setRaising(false);
            say('Escalated');
          }
        }}>
          {chosen === undefined
            ? <EmptyNote>An escalation is raised about one of the AI engineer's proposals or a task that failed; this engagement has neither yet.</EmptyNote>
            : <SelectField label="About" value={chosen.value} onChange={(e) => setAbout(e.target.value)} options={subjects} />}
          <SelectField label="Cause" value={cause} onChange={(e) => setCause(e.target.value as Escalation['cause'])} options={(Object.keys(CAUSE) as Escalation['cause'][]).filter((c) => c !== 'regulated_requirement').map((c) => ({ value: c, label: CAUSE[c] }))} />
          <SelectField label="To" value={path} onChange={(e) => setPath(e.target.value as Escalation['path'])} options={(Object.keys(PATH) as Escalation['path'][]).map((p) => ({ value: p, label: PATH[p] }))} />
          {path === 'support_ticket' ? <TextField label="Support reference" value={ticket} onChange={(e) => setTicket(e.target.value)} placeholder="SUP-…" /> : null}
          {raise.error !== undefined ? <ErrorMessage error={raise.error} /> : null}
          <FormActions><Button onClick={() => setRaising(false)}>Cancel</Button><Button type="submit" variant="primary" pending={raise.pending} disabled={chosen === undefined}>Raise</Button></FormActions>
        </form>
      </Dialog>
      <Dialog open={resolving !== undefined} onClose={() => setResolving(undefined)} title="Resolve the escalation" size="sm" busy={resolve.pending}>
        <form className={styles.form} onSubmit={async (event) => {
          event.preventDefault();
          const r = await resolve.run({ params: { escalationId: resolving!.id }, body: { note: note.trim() } });
          if (r.ok) {
            setResolving(undefined);
            setNote('');
            say('Resolved');
          }
        }}>
          <TextArea label="How it was settled" required rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
          {resolve.error !== undefined ? <ErrorMessage error={resolve.error} /> : null}
          <FormActions><Button onClick={() => setResolving(undefined)}>Cancel</Button><Button type="submit" variant="primary" pending={resolve.pending} disabled={note.trim() === ''}>Resolve</Button></FormActions>
        </form>
      </Dialog>
    </Section>
  );
}

function Results({ engagement }: { engagement: Engagement }) {
  const metrics = useQuery('getFdeMetrics', { params: { engagementId: engagement.id } });
  const cost = useQuery('readEngagementCost', { params: { engagementId: engagement.id } });
  return (
    <div className={styles.stack} data-grow-host="">
      <Section title="Cost" description="What it was charged against your allowance, and what its model calls cost.">
        <QueryView query={cost} what="Cost">
          {(c) => (
            <>
              <Properties columns={3} items={[
                ['Tokens charged', formatNumber(Number(c.tokensCharged))],
                ['Simulations charged', formatNumber(Number(c.simulationsCharged))],
                ['Model calls', `${formatNumber(c.modelCost.calls)}${c.modelCost.measured ? `, £${c.modelCost.amount}` : ', cost not measured'}`],
              ]} />
              {c.lines.length > 0 ? (
                <DataTable label="Charges" rows={c.lines} rowKey={(l) => `${l.operation}:${l.pool}:${l.source}`} dense columns={[
                  { id: 'op', header: 'For', primary: true, cell: (l) => l.operation.replaceAll('_', ' ') },
                  { id: 'pool', header: 'From', width: 'md', cell: (l) => `${l.pool}, ${l.source}` },
                  { id: 'units', header: 'Units', width: 'sm', align: 'end', cell: (l) => formatNumber(Number(l.units)) },
                  { id: 'n', header: 'Charges', width: 'sm', align: 'end', cell: (l) => String(l.charges) },
                ]} />
              ) : null}
            </>
          )}
        </QueryView>
      </Section>
      <Section title="Measures" description="From its own records; every ratio with its sample and how far a small one can be trusted.">
        <QueryView query={metrics} what="Measures">
          {(m) => (
            <>
              <DataTable label="Measures" rows={m.metrics} rowKey={(x) => `${x.metric}:${JSON.stringify(x.dimensions)}`} dense columns={[
                { id: 'metric', header: 'Measure', primary: true, cell: (x) => <span className={styles.stackTight}>{x.metric.replaceAll('_', ' ')}{Object.keys(x.dimensions).length > 0 ? <span className={styles.muted}>{Object.entries(x.dimensions).map(([k, v]) => `${k}: ${String(v)}`).join(', ')}</span> : null}</span> },
                { id: 'value', header: 'Value', width: 'md', cell: (x) => `${x.value} ${x.unit}${x.numerator !== null ? ` (${x.numerator}/${x.denominator})` : ''}` },
                { id: 'interval', header: '95% interval', width: 'md', cell: (x) => (x.interval === null ? '—' : `${(x.interval[0] * 100).toFixed(0)}–${(x.interval[1] * 100).toFixed(0)}%`) },
                { id: 'at', header: 'Measured', width: 'sm', cell: (x) => <Time value={x.measuredAt} /> },
              ]} />
              {m.notMeasured.length > 0 ? <p className={styles.muted}>Not measured: {m.notMeasured.map((x) => `${x.metric.replaceAll('_', ' ')} (${x.why})`).join('; ')}.</p> : null}
            </>
          )}
        </QueryView>
      </Section>
    </div>
  );
}

function Handover({ engagement }: { engagement: Engagement }) {
  const say = useToast();
  const people = useDirectory();
  const read = useQuery('getHandover', { params: { engagementId: engagement.id } });
  const accept = useMutation('acceptHandover', { invalidates: ['listEngagements'] });
  const [keep, setKeep] = useState(true);
  return (
    <Section title="Hand-over" description="Every artefact with the person who confirmed it, what was deferred and rejected, open escalations, and systems left out.">
      <QueryView query={read} what="The hand-over">
        {(h) => (
          <div className={styles.stack} data-grow-host="">
            <Properties columns={3} items={[
              ['Made', plural(h.artefacts.length, 'artefact')], ['Deferred', String(h.deferred.length)], ['Rejected', String(h.rejected.length)],
              ['Open escalations', String(h.openEscalations.length)], ['Systems left out', h.excludedSystems.length === 0 ? 'None' : h.excludedSystems.join(', ')],
              ['Charged', `${plural(Number(h.tokensConsumed), 'token')}`],
            ]} />
            <DataTable label="Artefacts" rows={h.artefacts} rowKey={(a) => a.proposalId} dense columns={[
              { id: 'kind', header: 'Artefact', primary: true, cell: (a) => KIND[a.kind] },
              { id: 'target', header: 'Made', cell: (a) => <span className={styles.mono}>{a.target ?? '—'}</span> },
              { id: 'by', header: 'Confirmed', width: 'md', cell: (a) => <span>{people.nameOf(a.decidedBy)}, <Time value={a.decidedAt} /></span> },
            ]} />
            {h.openEscalations.length > 0 ? <Banner tone="warn">Open escalations go with it: {h.openEscalations.map((x) => x.cause.replaceAll('_', ' ')).join(', ')}.</Banner> : null}
            {engagement.status === 'active' || engagement.status === 'paused' ? (
              <Panel>
                <form className={styles.form} onSubmit={async (event) => {
                  event.preventDefault();
                  const r = await accept.run({ params: { engagementId: engagement.id }, body: { keepReliability: keep } });
                  if (r.ok) say(r.data.successorEngagementId !== null ? 'Handed over: it keeps watching your systems' : 'Handed over');
                }}>
                  <Checkbox label="Keep watching the systems" checked={keep} onChange={() => setKeep(!keep)}
                    hint="Every other AI worker stops. One keeps watching your systems and proposes repairs when they change, within the organisation's monthly limit." />
                  {accept.error !== undefined ? <ErrorMessage error={accept.error} /> : null}
                  <FormActions><Button type="submit" variant="primary" pending={accept.pending} blocked={accept.blocked}>Accept the hand-over</Button></FormActions>
                </form>
              </Panel>
            ) : null}
          </div>
        )}
      </QueryView>
    </Section>
  );
}

// ----------------------------------------------------------------------------- the engagement page and list

type TabId = 'overview' | 'usecases' | 'systems' | 'proposals' | 'sessions' | 'escalations' | 'results' | 'handover';

function EngagementPage({ engagementId }: { engagementId: string }) {
  const say = useToast();
  const permits = usePermits();
  const read = useQuery('getEngagement', { params: { engagementId } }, { refreshMs: 30_000 });
  const pause = useMutation('pauseEngagement', { invalidates: ['listEngagements'] });
  const resume = useMutation('resumeEngagement', { invalidates: ['listEngagements'] });
  const stop = useMutation('stopEngagement', { invalidates: ['listEngagements'] });
  const close = useMutation('closeEngagement', { invalidates: ['listEngagements'] });
  const [stopping, setStopping] = useState(false);
  const [closing, setClosing] = useState(false);
  const [limits, setLimits] = useState(false);
  const [people, setPeople] = useState(false);
  const e = read.data;
  usePageContext({ scope: { kind: 'page', page: 'studio' }, scopeLabel: e?.name ?? 'Work for the AI engineer' });
  const tabs: readonly TabDef<TabId>[] = [
    { id: 'overview', label: 'Overview' }, { id: 'usecases', label: 'Use cases' }, { id: 'systems', label: 'Systems and tasks' },
    { id: 'proposals', label: 'Proposals', count: e?.proposals.pending !== undefined && e.proposals.pending > 0 ? e.proposals.pending : undefined },
    { id: 'sessions', label: 'Sessions' }, { id: 'escalations', label: 'Escalations', count: e !== undefined && e.openEscalations > 0 ? e.openEscalations : undefined },
    { id: 'results', label: 'Cost and measures' }, { id: 'handover', label: 'Hand-over' },
  ];
  const [tab, setTab] = useTab(tabs);
  if (e === undefined) {
    return <Page title="AI engineer" crumbs={CRUMBS}>
      {read.status === 'error' ? <ErrorMessage error={read.error} onRetry={read.refetch} /> : <Loading label="Reading its work" />}
    </Page>;
  }
  const live = e.status === 'active' || e.status === 'paused';
  const error = pause.error ?? resume.error;
  return (
    <Page title={e.name} crumbs={CRUMBS}
      meta={<span className={styles.row}><Badge tone={STATUS[e.status].tone}>{STATUS[e.status].label}</Badge>
        <span>{e.status === 'handed_over' ? 'Handed over' : whereItIs(e.currentStage)}</span></span>}
      actions={live ? (
        <>
          {e.status === 'active'
            ? <Button icon="pause" pending={pause.pending} blocked={pause.blocked} onClick={async () => {
              const r = await pause.run({ params: { engagementId } });
              if (r.ok) say('Paused: no new task starts');
            }}>Pause</Button>
            : <Button icon="play" pending={resume.pending} blocked={resume.blocked} onClick={async () => {
              const r = await resume.run({ params: { engagementId } });
              if (r.ok) say('Resumed');
            }}>Resume</Button>}
          <Button variant="danger" icon="stop" blocked={stop.blocked} onClick={() => setStopping(true)}>Stop</Button>
          <Menu label="More for this work" items={[
            { label: 'Owner and engineer', icon: 'people', onSelect: () => setPeople(true), blocked: permits('nameFdeEngagementOwner') },
            { label: 'How fast it works', icon: 'filter', onSelect: () => setLimits(true), blocked: permits('setEngagementLimits') },
            { separator: true },
            { label: 'Close it…', icon: 'close', onSelect: () => setClosing(true), blocked: permits('closeEngagement') },
          ]} renderTrigger={(p) => <IconButton {...p} label="More for this work" icon="more" />} />
        </>
      ) : undefined}>
      {error !== undefined ? <ErrorMessage error={error} /> : null}
      <Tabs label="Engagement" tabs={tabs} current={tab} onChange={setTab} />
      <TabPanel id={tab}>
        {tab === 'overview' ? <Overview engagement={e} onPeople={() => setPeople(true)} /> : null}
        {tab === 'usecases' ? <UseCases engagementId={e.id} onProposals={() => setTab('proposals')} /> : null}
        {tab === 'systems' ? <Systems engagement={e} /> : null}
        {tab === 'proposals' ? <Proposals engagement={e} /> : null}
        {tab === 'sessions' ? <Sessions engagement={e} /> : null}
        {tab === 'escalations' ? <Escalations engagement={e} /> : null}
        {tab === 'results' ? <Results engagement={e} /> : null}
        {tab === 'handover' ? <Handover engagement={e} /> : null}
      </TabPanel>
      {limits ? <PaceDialog engagement={e} open onClose={() => setLimits(false)} /> : null}
      {people ? <PeopleDialog engagement={e} open onClose={() => setPeople(false)} /> : null}
      <ConfirmDialog open={stopping} onClose={() => setStopping(false)} title={`Stop ${e.name}?`} confirmLabel="Stop it now" tone="danger" typeToConfirm="stop"
        onConfirm={async () => {
          const r = await stop.run({ params: { engagementId } });
          if (r.ok) say('Stopped: every AI worker has been stopped');
          return r;
        }}>
        <p>Every AI worker stops at its next step, its waiting proposals are withdrawn and its tasks cancelled. It cannot be resumed; what people already confirmed stays.</p>
      </ConfirmDialog>
      <ConfirmDialog open={closing} onClose={() => setClosing(false)} title={`Close ${e.name}?`} confirmLabel="Close it" tone="danger"
        onConfirm={async () => {
          const r = await close.run({ params: { engagementId } });
          if (r.ok) say('Closed');
          return r;
        }}>
        <p>It ends without a hand-over: its AI workers stop and nothing further is proposed. To keep it watching your systems, accept the hand-over instead.</p>
      </ConfirmDialog>
    </Page>
  );
}

/** ENG-763: the regulatory requirements waiting on the reader as compliance officer; nothing for anyone else. */
function MyReviews() {
  const mine = useQuery('listMyComplianceReviews', {});
  const reviews = mine.data?.reviews ?? [];
  if (reviews.length === 0) return null;
  return (
    <Section title={`Waiting for you as compliance officer (${reviews.length})`}
      description="Regulatory requirements of what the AI engineer builds. Nothing is built for one until you confirm, change or withdraw it.">
      <DataTable label="Regulatory requirements waiting for you" rows={reviews} rowKey={(x) => x.escalationId}
        rowHref={(x) => hrefWith('/studio/engineer/', { engagement: x.engagementId, tab: 'usecases', useCase: x.useCaseId })} columns={[
          { id: 'req', header: 'Requirement', primary: true, cell: (x) => <span className={styles.stackTight}><span>{x.ref}: {x.statement}</span><span className={styles.muted}>{x.useCase}</span></span> },
          { id: 'work', header: 'For', width: 'md', cell: (x) => x.engagementName },
          { id: 'at', header: 'Sent', width: 'sm', cell: (x) => <Time value={x.createdAt} /> },
        ]} />
    </Section>
  );
}

function EngagementList() {
  const [params, set] = useParams();
  const people = useDirectory();
  const list = useQuery('listEngagements', {});
  const settings = useQuery('readAiEngineerSettings', {});
  const blocked = useBlocked('startEngagement');
  usePageContext({ scope: { kind: 'page', page: 'studio' }, scopeLabel: 'AI engineer' });
  return (
    <Page title="AI engineer" crumbs={[{ label: 'Apps and tools' }]}
      description="Say what to build or improve. It works through fixed steps, from checking your systems to working apps, and proposes each piece for your people to accept; its owner signs off each step."
      meta={settings.data !== undefined ? <span>This month: <MonthLine month={settings.data.month} settings={settings.data} /></span> : undefined}
      actions={<Button variant="primary" icon="plus" blocked={blocked} onClick={() => set({ new: '1' })}>Give it work</Button>}>
      <MyReviews />
      <MyQuestions />
      <QueryView query={list} what="Its work" isEmpty={(d) => d.engagements.length === 0}
        empty={<Tutorial of="studio.engineer" icon="sparkle" title="Nothing given to it yet" action={<Button variant="primary" blocked={blocked} onClick={() => set({ new: '1' })}>Give it work</Button>}>
          Say what to build or improve; it checks your systems, asks what it cannot settle, and proposes each piece, step by step.
        </Tutorial>}>
        {(d) => (
          <DataTable label="Work for the AI engineer" rows={d.engagements} rowKey={(x) => x.id} rowHref={(x) => hrefWith('/studio/engineer/', { engagement: x.id })} columns={[
            { id: 'name', header: 'Work', primary: true, sortValue: (x) => x.name, cell: (x) => x.name },
            { id: 'state', header: 'State', width: 'md', cell: (x) => <Badge tone={STATUS[x.status].tone}>{STATUS[x.status].label}</Badge> },
            { id: 'step', header: 'Where it is', width: 'lg', cell: (x) => (x.status === 'handed_over' ? 'Handed over' : whereItIs(x.currentStage)) },
            { id: 'owner', header: 'Owner', width: 'md', cell: (x) => people.nameOf(x.ownerMembershipId) },
            { id: 'at', header: 'Started', width: 'sm', sortValue: (x) => x.startedAt, cell: (x) => <Time value={x.startedAt} /> },
          ]} />
        )}
      </QueryView>
      {params.get('new') !== null ? <StartDialog open onClose={() => set({ new: undefined })} /> : null}
    </Page>
  );
}

export function Fde() {
  const [params] = useParams();
  const id = params.get('engagement');
  return id !== null ? <EngagementPage key={id} engagementId={id} /> : <EngagementList />;
}
