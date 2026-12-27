'use client';

// The requirements contract (ENG-626), as people work with it on a use case: what it must do, each requirement
// numbered (REQ-001), in their words or marked as the AI engineer's assumption, with how each is checked. Nothing is built
// until each is confirmed; nothing is proposed until every one it must do is checked, withdrawn or waived (the release
// check). A requirement is changed, withdrawn or waived with a reason, never deleted; its history is kept and shown.
// Security and administration requirements are changed only by the people responsible for them. `BuiltFor` shows,
// on a pipeline or app, the requirements it was accepted to deliver, so a change to it can be checked against them.
// ENG-627: each requirement's independent tests (written by the assurance AI, never by the one that builds) and their
// verdicts; what its review of the contract's depth found, and the requirements it raised for the owner to decide.
// ENG-628: an app test's latest run in the cell's browser: who it ran as, each step and how it ended, in words.

import { useState } from 'react';
import { formatRelative, plural } from '../../utils/format.util.ts';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions, RadioGroup, SelectField, TextArea, TextField } from '../../components/field.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { useWorkspace } from '../../shell/context.shell.tsx';
import styles from './connect.view.module.css';

type UseCase = Output<'getUseCase'>;
type Requirement = UseCase['requirements'][number];
type Kind = Requirement['kind'];
type Check = Requirement['acceptance'][number]['check'];
type Concern = Exclude<Requirement['concern'], 'platform_control'>;
type Tone = 'ok' | 'warn' | 'danger' | 'neutral' | 'info';

const KIND: Record<Kind, string> = {
  objective: 'Goal', functional: 'Must do', constraint: 'Limit', non_functional: 'How well', success_criterion: 'How you will know',
};
const STATUS: Record<Requirement['status'], { label: string; tone: Tone }> = {
  proposed: { label: 'To confirm', tone: 'warn' }, confirmed: { label: 'Confirmed', tone: 'info' }, implemented: { label: 'Built, not yet checked', tone: 'info' },
  verified: { label: 'Checked', tone: 'ok' }, blocked: { label: 'Nothing built for it', tone: 'danger' }, failed: { label: 'Not met', tone: 'danger' },
  withdrawn: { label: 'Withdrawn', tone: 'neutral' }, waived: { label: 'Waived', tone: 'neutral' },
};
const SOURCE: Record<Requirement['source'], string> = { quoted: 'Your words', data: 'Found in your data', assumed: 'Assumed by the AI engineer' };
const CONCERN: Record<Requirement['concern'], string | null> = {
  business: null, security: 'Security', administration: 'Administration', regulatory: 'Regulatory', platform_control: 'Platform security control',
};
const CHECK: Record<Check, string> = { build: 'Silo checks what is built', figure: 'You confirm a figure it works out', person: 'You confirm it does this' };
const live = (r: Requirement): boolean => r.status !== 'withdrawn' && r.status !== 'waived';
/** Changed only while the use case waits on people. */
const CHANGEABLE: ReadonlySet<UseCase['status']> = new Set(['asking', 'ready', 'blocked', 'presented']);
const INVALIDATES = ['getUseCase', 'listUseCases', 'listFindingFixes', 'getRequirementTrace', 'listAffectedRequirements'] as const;

/** The release check's outcome, where the use case was held back. */
const DIMENSION: Record<NonNullable<UseCase['depth']>['dimensions'][number]['dimension'], string> = {
  functional_depth: 'What it does', operational_depth: 'How it runs day to day', exception_handling: 'When something goes wrong', integration: 'Other systems',
  data_integrity: 'The data being right', user_experience: 'The people using it', autonomy: 'What it does on its own', resilience: 'Staying up',
  maintainability: 'Keeping it working', business_value: 'The result for the business',
};

/** ENG-627: the independent review of whether the requirements go deep enough, and what it raised. */
export function DepthReview({ u }: { u: UseCase }) {
  if (u.depth === null) return null;
  const shallow = u.depth.dimensions.filter((d) => !d.adequate);
  return (
    <Banner tone={shallow.length > 0 ? 'warn' : 'info'} title={shallow.length > 0 ? 'The independent review found gaps in what it must do' : 'The independent review found nothing missing'}>
      {shallow.length > 0 ? (
        <>
          <ul className={styles.plainList}>{shallow.map((d) => <li key={d.dimension}><strong>{DIMENSION[d.dimension]}</strong>: {d.note}</li>)}</ul>
          {u.depth.raised.length > 0 ? <p>It raised {u.depth.raised.join(', ')} below, marked “Raised by the independent review”: confirm each, change it, or withdraw it with your reason.</p> : null}
        </>
      ) : <p>It reviewed the requirements on ten points, from what it does to what happens when something goes wrong.</p>}
    </Banner>
  );
}

export function GateBanner({ u }: { u: UseCase }) {
  if (u.gate === null || u.gate.outcome === 'passed' || u.status !== 'blocked') return null;
  return (
    <Banner tone="danger" title="Held back: not everything it must do is done">
      <p>Nothing is proposed until every requirement it must do is checked, withdrawn or waived. Build it again, or change, withdraw or waive a requirement below (with your reason).</p>
      <ul className={styles.plainList}>{u.gate.blockers.map((b) => <li key={b.requirementId}><strong className={styles.mono}>{b.ref}</strong> {STATUS[b.status].label}: {b.why}</li>)}</ul>
    </Banner>
  );
}

/** The contract: each requirement, what to confirm, and adding one. */
export function Requirements({ u }: { u: UseCase }) {
  const say = useToast();
  const people = useDirectory();
  const workspace = useWorkspace();
  const settings = useQuery('readAiEngineerSettings', {});
  const confirm = useMutation('confirmUseCaseRequirements', { invalidates: [...INVALIDATES, 'listMyComplianceReviews', 'listFdeEscalations'] });
  const [adding, setAdding] = useState(false);
  // ENG-763: with regulatory review on, a regulatory requirement is the compliance officer's alone to confirm.
  const officer = settings.data?.regulatoryReview === true ? settings.data.complianceOfficerMembershipId : null;
  const isOfficer = officer !== null && officer === workspace.session.membershipId;
  const theirs = (r: Requirement) => officer !== null && r.concern === 'regulatory';
  const waiting = u.requirements.filter((r) => r.status === 'proposed');
  const regulatory = waiting.filter(theirs);
  const proposed = waiting.filter((r) => !theirs(r));
  const changeable = CHANGEABLE.has(u.status);
  if (u.requirements.length === 0) return null;
  return (
    <div className={styles.stackTight}>
      <h3 className={styles.subheading}>What it must do</h3>
      <p className={styles.muted}>
        Each requirement says how it is checked. Nothing is built until each is confirmed, and nothing is proposed until every one marked “must” is checked,
        withdrawn or waived, and each needs an independent check: a test written by a separate assurance AI from your words, or your own
        confirmation.{u.gate?.outcome === 'passed' ? ' The release check passed for the latest build.' : ''}
      </p>
      <DepthReview u={u} />
      {proposed.length > 0 && changeable ? (
        <Banner tone="warn" title={`Confirm ${proposed.length === 1 ? 'this requirement' : `these ${proposed.length} requirements`} before it builds`}
          action={<Button variant="primary" pending={confirm.pending} blocked={confirm.blocked} onClick={async () => {
            const r = await confirm.run({ params: { useCaseId: u.id }, body: { requirements: proposed.map((x) => ({ id: x.id, version: x.version })) } });
            if (r.ok) say(proposed.length === 1 ? 'Confirmed' : `${proposed.length} requirements confirmed`);
          }}>{proposed.length === 1 ? 'Confirm it' : `Confirm all ${proposed.length}`}</Button>}>
          Read each one: change any that is not right, or withdraw one you do not need. Those marked “Assumed” are the AI engineer’s assumptions.
        </Banner>
      ) : null}
      {regulatory.length > 0 && changeable ? (isOfficer ? (
        <Banner tone="warn" title={`As compliance officer, confirm ${regulatory.length === 1 ? 'this regulatory requirement' : `these ${regulatory.length} regulatory requirements`}`}
          action={<Button variant="primary" pending={confirm.pending} blocked={confirm.blocked} onClick={async () => {
            const r = await confirm.run({ params: { useCaseId: u.id }, body: { requirements: regulatory.map((x) => ({ id: x.id, version: x.version })) } });
            if (r.ok) say(regulatory.length === 1 ? 'Confirmed' : `${regulatory.length} regulatory requirements confirmed`);
          }}>{regulatory.length === 1 ? 'Confirm it' : `Confirm all ${regulatory.length}`}</Button>}>
          Only you can confirm, change or withdraw these. Nothing is built for this use case until you have.
        </Banner>
      ) : (
        <Banner tone="info" title={`${plural(regulatory.length, 'regulatory requirement')} waiting for ${people.nameOf(officer)}`}>
          Your organisation sends regulatory requirements to its compliance officer, who alone confirms, changes or withdraws them. They have been told.
        </Banner>
      )) : null}
      {confirm.error !== undefined ? <ErrorMessage error={confirm.error} /> : null}
      <ol className={styles.plainList}>{u.requirements.map((r) => <RequirementCard key={r.id} r={r} useCaseId={u.id} changeable={changeable} />)}</ol>
      {changeable ? <span><Button size="sm" variant="ghost" icon="plus" onClick={() => setAdding(true)}>Add a requirement</Button></span> : null}
      <AddRequirement open={adding} onClose={() => setAdding(false)} useCaseId={u.id} />
    </div>
  );
}

function RequirementCard({ r, useCaseId, changeable }: { r: Requirement; useCaseId: string; changeable: boolean }) {
  const say = useToast();
  const confirm = useMutation('confirmUseCaseRequirements', { invalidates: [...INVALIDATES] });
  const [open, setOpen] = useState<'amend' | 'withdraw' | 'waive' | 'history' | null>(null);
  const control = r.concern === 'platform_control';
  return (
    <li className={styles.stackTight} aria-label={`${r.ref} ${r.statement}`}>
      <span className={styles.row}>
        <strong className={styles.mono}>{r.ref}</strong>
        <Badge tone="neutral">{KIND[r.kind]}</Badge>
        <Badge tone={r.priority === 'mandatory' ? 'info' : 'neutral'}>{r.priority === 'mandatory' ? 'Must' : 'Optional'}</Badge>
        {CONCERN[r.concern] !== null ? <Badge tone="warn">{CONCERN[r.concern]}</Badge> : null}
        {r.raisedBy === 'assurance' ? <Badge tone="warn">Raised by the independent review</Badge> : null}
        <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
      </span>
      <span style={live(r) ? undefined : { textDecoration: 'line-through' }}>{r.statement}</span>
      <span className={styles.muted}>{SOURCE[r.source]}{r.quote !== null && r.quote !== r.statement ? <>: “{r.quote}”</> : null}</span>
      <ul className={styles.plainList}>{r.acceptance.map((c, i) => (
        <li key={i} className={styles.row}>
          <span>{i + 1}. {c.criterion}</span>
          <span className={styles.muted}>({CHECK[c.check]})</span>
          {c.result === 'passed' ? <Badge tone="ok">Passed</Badge> : c.result === 'failed' ? <Badge tone="danger">Not met</Badge> : null}
        </li>
      ))}</ul>
      {r.tests.length > 0 ? (
        <ul className={styles.plainList} aria-label={`Independent tests of ${r.ref}`}>{r.tests.map((t) => (
          <li key={t.id} className={styles.stackTight}>
            <span className={styles.row}>
              <span className={styles.muted}>{t.kind === 'app' ? `App test of check ${t.criterion}` : `Independent test of check ${t.criterion}`}:</span><span>{t.statement}</span>
              {t.result === 'passed' ? <Badge tone="ok">Passed</Badge> : t.result === 'failed' ? <Badge tone="danger">Failed</Badge> : <Badge tone="neutral">Not run yet</Badge>}
              {t.why !== null ? <span className={styles.muted}>({t.why})</span> : null}
            </span>
            {t.run !== null ? <AppRun run={t.run} /> : null}
          </li>
        ))}</ul>
      ) : null}
      {r.implementedBy.length > 0 ? <span className={styles.muted}>Built for it: {r.implementedBy.map((p) => p.piece).join(', ')}</span> : null}
      {r.reason !== null && r.status !== 'verified' ? <span className={styles.muted}>{r.status === 'withdrawn' || r.status === 'waived' ? 'Why: ' : ''}{r.reason}</span> : null}
      <span className={styles.row}>
        {changeable && !live(r) && !control ? <Button size="sm" pending={confirm.pending} blocked={confirm.blocked} onClick={async () => {
          const out = await confirm.run({ params: { useCaseId }, body: { requirements: [{ id: r.id, version: r.version }] } });
          if (out.ok) say(`${r.ref} is wanted again`);
        }}>Want it again</Button> : null}
        {changeable && live(r) && !control ? <Button size="sm" variant="ghost" onClick={() => setOpen('amend')}>Change</Button> : null}
        {changeable && live(r) && !control ? <Button size="sm" variant="ghost" onClick={() => setOpen('withdraw')}>Withdraw</Button> : null}
        {changeable && live(r) && !control && r.priority === 'mandatory' ? <Button size="sm" variant="ghost" onClick={() => setOpen('waive')}>Waive</Button> : null}
        <Button size="sm" variant="ghost" onClick={() => setOpen('history')}>History</Button>
      </span>
      {confirm.error !== undefined ? <ErrorMessage error={confirm.error} /> : null}
      {open === 'amend' ? <AmendRequirement r={r} onClose={() => setOpen(null)} /> : null}
      {open === 'withdraw' || open === 'waive' ? <ReleaseRequirement r={r} to={open} onClose={() => setOpen(null)} /> : null}
      {open === 'history' ? <RequirementHistory r={r} onClose={() => setOpen(null)} /> : null}
    </li>
  );
}

/** Acceptance criteria, each a statement and how it is checked. */
function CriteriaEditor({ value, onChange }: { value: { criterion: string; check: Check }[]; onChange: (next: { criterion: string; check: Check }[]) => void }) {
  return (
    <fieldset className={styles.stackTight}>
      <legend>How it is checked</legend>
      {value.map((c, i) => (
        <div key={i} className={styles.row}>
          <TextField label={`Check ${i + 1}`} hideLabel placeholder="What must be true" value={c.criterion} onChange={(e) => onChange(value.map((x, n) => (n === i ? { ...x, criterion: e.target.value } : x)))} />
          <SelectField label={`How check ${i + 1} is decided`} hideLabel value={c.check} onChange={(e) => onChange(value.map((x, n) => (n === i ? { ...x, check: e.target.value as Check } : x)))}
            options={(Object.keys(CHECK) as Check[]).map((k) => ({ value: k, label: CHECK[k] }))} />
          {value.length > 1 ? <Button size="sm" variant="ghost" onClick={() => onChange(value.filter((_, n) => n !== i))}>Remove</Button> : null}
        </div>
      ))}
      {value.length < 10 ? <span><Button size="sm" variant="ghost" icon="plus" onClick={() => onChange([...value, { criterion: '', check: 'person' }])}>Add a check</Button></span> : null}
    </fieldset>
  );
}

function AmendRequirement({ r, onClose }: { r: Requirement; onClose: () => void }) {
  const say = useToast();
  const amend = useMutation('amendUseCaseRequirement', { invalidates: [...INVALIDATES] });
  const [statement, setStatement] = useState(r.statement);
  const [priority, setPriority] = useState<Requirement['priority']>(r.priority);
  const [criteria, setCriteria] = useState(r.acceptance.map(({ criterion, check }) => ({ criterion, check })));
  const [reason, setReason] = useState('');
  const complete = statement.trim().length >= 3 && reason.trim().length >= 3 && criteria.every((c) => c.criterion.trim() !== '');
  return (
    <Dialog open onClose={onClose} title={`Change ${r.ref}`} size="md" busy={amend.pending}>
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        const out = await amend.run({ params: { requirementId: r.id }, body: {
          version: r.version, reason: reason.trim(), ...(statement.trim() !== r.statement ? { statement: statement.trim() } : {}),
          ...(priority !== r.priority ? { priority } : {}), acceptance: criteria.map((c) => ({ criterion: c.criterion.trim(), check: c.check })),
        } });
        if (out.ok) { onClose(); say(`${r.ref} changed; ${out.data.status === 'ready' ? 'build it again to deliver the change' : 'it is confirmed as you wrote it'}`); }
      }}>
        <TextArea label="What it must do" rows={3} required value={statement} onChange={(e) => setStatement(e.target.value)} />
        <RadioGroup name={`priority-${r.id}`} label="Is it a must?" value={priority} onChange={setPriority}
          options={[{ value: 'mandatory', label: 'Must: nothing is proposed without it' }, { value: 'optional', label: 'Optional' }]} />
        <CriteriaEditor value={criteria} onChange={setCriteria} />
        <TextArea label="Why it changes" rows={2} required value={reason} onChange={(e) => setReason(e.target.value)} hint="Kept with the requirement's history." />
        {amend.error !== undefined ? <ErrorMessage error={amend.error} /> : null}
        <FormActions><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" disabled={!complete} pending={amend.pending}>Change it</Button></FormActions>
      </form>
    </Dialog>
  );
}

function ReleaseRequirement({ r, to, onClose }: { r: Requirement; to: 'withdraw' | 'waive'; onClose: () => void }) {
  const say = useToast();
  const withdraw = useMutation('withdrawUseCaseRequirement', { invalidates: [...INVALIDATES] });
  const waive = useMutation('waiveUseCaseRequirement', { invalidates: [...INVALIDATES] });
  const m = to === 'withdraw' ? withdraw : waive;
  const [reason, setReason] = useState('');
  return (
    <Dialog open onClose={onClose} title={`${to === 'withdraw' ? 'Withdraw' : 'Waive'} ${r.ref}`} size="sm" busy={m.pending}>
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        const body = { version: r.version, reason: reason.trim() };
        const out = to === 'withdraw' ? await withdraw.run({ params: { requirementId: r.id }, body }) : await waive.run({ params: { requirementId: r.id }, body });
        if (out.ok) { onClose(); say(out.data.status === 'presenting' ? `${r.ref} ${to === 'withdraw' ? 'withdrawn' : 'waived'}: it goes to the release check again` : `${r.ref} ${to === 'withdraw' ? 'withdrawn' : 'waived'}`); }
      }}>
        <p>{to === 'withdraw'
          ? 'Withdrawn, it is no longer wanted. It is kept, with your reason, and can be wanted again.'
          : 'Waived, it is still wanted but what was built is proposed without it. It is kept, with your reason.'}</p>
        {r.concern !== 'business' ? <p className={styles.muted}>This requirement is about {CONCERN[r.concern]?.toLowerCase()}: only the people responsible for that may {to} it.</p> : null}
        <TextArea label="Your reason" rows={3} required value={reason} onChange={(e) => setReason(e.target.value)} />
        {withdraw.error !== undefined ? <ErrorMessage error={withdraw.error} /> : null}
        {waive.error !== undefined ? <ErrorMessage error={waive.error} /> : null}
        <FormActions><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" disabled={reason.trim().length < 3} pending={m.pending}>{to === 'withdraw' ? 'Withdraw it' : 'Waive it'}</Button></FormActions>
      </form>
    </Dialog>
  );
}

function AddRequirement({ open, onClose, useCaseId }: { open: boolean; onClose: () => void; useCaseId: string }) {
  const say = useToast();
  const add = useMutation('addUseCaseRequirement', { invalidates: [...INVALIDATES] });
  const [kind, setKind] = useState<Kind>('functional');
  const [statement, setStatement] = useState('');
  const [priority, setPriority] = useState<Requirement['priority']>('mandatory');
  const [concern, setConcern] = useState<Concern>('business');
  const [criteria, setCriteria] = useState<{ criterion: string; check: Check }[]>([{ criterion: '', check: 'person' }]);
  const complete = statement.trim().length >= 3 && criteria.every((c) => c.criterion.trim() !== '');
  return (
    <Dialog open={open} onClose={onClose} title="Add a requirement" size="md" busy={add.pending}>
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        const out = await add.run({ params: { useCaseId }, body: { kind, statement: statement.trim(), priority, concern, acceptance: criteria.map((c) => ({ criterion: c.criterion.trim(), check: c.check })) } });
        if (out.ok) { onClose(); setStatement(''); setCriteria([{ criterion: '', check: 'person' }]); say('Added, in your words'); }
      }}>
        <SelectField label="What kind" value={kind} onChange={(e) => setKind(e.target.value as Kind)} options={(Object.keys(KIND) as Kind[]).map((k) => ({ value: k, label: KIND[k] }))} />
        <TextArea label="What it must do" rows={3} required value={statement} onChange={(e) => setStatement(e.target.value)} />
        <RadioGroup name="new-priority" label="Is it a must?" value={priority} onChange={setPriority}
          options={[{ value: 'mandatory', label: 'Must: nothing is proposed without it' }, { value: 'optional', label: 'Optional' }]} />
        <SelectField label="Whose responsibility" value={concern} onChange={(e) => setConcern(e.target.value as Concern)}
          options={[{ value: 'business', label: 'The business (yours)' }, { value: 'security', label: 'Security' }, { value: 'administration', label: 'Administration' },
            { value: 'regulatory', label: 'Regulatory: a law, regulation, licence or standard' }]}
          hint="Security and administration requirements are changed, withdrawn or waived only by the people responsible for them; regulatory ones by your compliance officer, where your organisation sends them there." />
        <CriteriaEditor value={criteria} onChange={setCriteria} />
        {add.error !== undefined ? <ErrorMessage error={add.error} /> : null}
        <FormActions><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" disabled={!complete} pending={add.pending}>Add it</Button></FormActions>
      </form>
    </Dialog>
  );
}

const METHOD: Record<string, string> = { build: 'Silo\'s checks', figure: 'a figure confirmed', person: 'a person\'s confirmation', test: 'an independent test' };
const CHANGE: Record<string, string> = {
  proposed: 'Proposed by the AI engineer', confirmed: 'Confirmed', amended: 'Changed', reinstated: 'Wanted again', withdrawn: 'Withdrawn', waived: 'Waived',
  implemented: 'Built', verified: 'Checked', failed: 'Not met', blocked: 'Nothing built for it',
};

/** Every version, what delivers it and how it was checked. */
function RequirementHistory({ r, onClose }: { r: Requirement; onClose: () => void }) {
  const people = useDirectory();
  const trace = useQuery('getRequirementTrace', { params: { requirementId: r.id } });
  return (
    <Dialog open onClose={onClose} title={`${r.ref}: its history`} size="lg">
      <QueryView query={trace} what="The history">
        {(t) => (
          <div className={styles.stackTight}>
            <ol className={styles.plainList}>{t.versions.map((v) => (
              <li key={v.version} className={styles.stackTight}>
                <span className={styles.row}><strong>Version {v.version}</strong><Badge tone={STATUS[v.status].tone}>{CHANGE[v.change] ?? v.change}</Badge>
                  <span className={styles.muted}>{v.actor === 'person' ? `by ${people.nameOf(v.changedBy)}` : v.actor === 'fde' ? 'by the AI engineer' : `by Silo, build ${v.round}`}, <Time value={v.createdAt} /></span></span>
                {v.change === 'proposed' || v.change === 'amended' ? <span>{v.statement}</span> : null}
                {v.reason !== null ? <span className={styles.muted}>{v.reason}</span> : null}
              </li>
            ))}</ol>
            {t.links.some((l) => l.kind === 'applied_as') ? (
              <p>Delivered by: {t.links.filter((l) => l.kind === 'applied_as').map((l) => `${l.piece ?? l.artefactKind} (${l.artefactKind?.replace('_', ' ')} version ${l.artefactVersion ?? '?'})`).join(', ')}</p>
            ) : null}
            {t.verifications.length > 0 ? (
              <p className={styles.muted}>Checks: {t.verifications.map((v) => `build ${v.round}, check ${v.criterion} by ${METHOD[v.method] ?? v.method}: ${v.result === 'passed' ? 'passed' : 'not met'}`).join('; ')}</p>
            ) : null}
            {t.gates.length > 0 ? (
              <p className={styles.muted}>Release checks: {t.gates.map((g) => `build ${g.round} ${g.outcome === 'passed' ? 'passed' : 'held back'}${g.satisfied ? '' : ' (this one was not met)'}`).join('; ')}</p>
            ) : null}
          </div>
        )}
      </QueryView>
    </Dialog>
  );
}

/** On a pipeline or app: the requirements it was accepted to deliver, and the checks to run again after changing it. */
export function BuiltFor({ artefactKind, artefactId }: { artefactKind: 'pipeline' | 'app'; artefactId: string }) {
  const affected = useQuery('listAffectedRequirements', { query: { artefactKind, artefactId } });
  const found = affected.data?.requirements ?? [];
  if (found.length === 0) return null;
  return (
    <Section title="What it was built for" description="The AI engineer built this for these requirements. After changing it, check them again.">
      <ul className={styles.plainList}>{found.map((a) => (
        <li key={a.requirement.id} className={styles.stackTight}>
          <span className={styles.row}><strong className={styles.mono}>{a.requirement.ref}</strong>{a.requirement.statement}
            <Badge tone={STATUS[a.requirement.status].tone}>{STATUS[a.requirement.status].label}</Badge></span>
          <span className={styles.muted}>From the use case “{a.description.length > 100 ? `${a.description.slice(0, 100)}…` : a.description}”, accepted at version {a.artefactVersion ?? '?'}</span>
          <ul className={styles.plainList}>{a.checks.map((c) => (
            <li key={c.criterion}>{c.criterion}. {c.statement} <span className={styles.muted}>({CHECK[c.check]}{c.lastResult !== null ? `; last ${c.lastResult === 'passed' ? 'passed' : 'not met'}` : ''})</span></li>
          ))}</ul>
        </li>
      ))}</ul>
    </Section>
  );
}

type Run = NonNullable<Requirement['tests'][number]['run']>;
const STEP: Record<Run['steps'][number]['outcome'], string> = { done: 'Done', failed: 'Failed', refused: 'Refused', skipped: 'Not reached' };

/** ENG-628: an app test's run in the cell's browser, opened as a test identity: each step a person would take, and how it ended. */
function AppRun({ run }: { run: Run }) {
  return (
    <details>
      <summary className={styles.muted}>
        Operated {run.piece} in a browser{run.role === null ? '' : ` as someone with the ${run.role} role`}, {formatRelative(run.at)}: {run.statement}
      </summary>
      <ol className={styles.plainList} aria-label="What the test did">{run.steps.map((step, i) => (
        <li key={i} className={styles.row}>
          <span>{i + 1}. {step.did}</span>
          <Badge tone={step.outcome === 'done' ? 'ok' : step.outcome === 'skipped' ? 'neutral' : step.outcome === 'refused' ? 'info' : 'danger'}>{STEP[step.outcome]}</Badge>
          {step.detail !== null ? <span className={styles.muted}>({step.detail})</span> : null}
        </li>
      ))}</ol>
      <span className={styles.muted}>
        {run.consoleErrors === 0 ? 'The page reported no errors.' : `The page reported ${run.consoleErrors} error${run.consoleErrors === 1 ? '' : 's'}.`}
        {' '}{run.evidence ? 'Screenshots of each step and a trace are kept with the run.' : 'No screenshots were kept: this Silo has no file storage for them.'}
      </span>
    </details>
  );
}
