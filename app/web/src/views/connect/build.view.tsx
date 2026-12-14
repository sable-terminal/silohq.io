'use client';

// A connector the AI builder wrote, from its documentation to live (D370), as steps a person
// follows: written from the documentation; the sign-in app their organisation makes at the
// provider (its guide, the values to paste and the form, in the step); signed in, or its
// credentials; the system read (a sample of each object, the connector corrected from what came
// back); its tests; the object types it proposes, confirmed here; and live. Each step says
// whether it is done, working, waiting on an earlier one or needs attention, in plain words, with
// its one action; every action says what it did; and a step that finishes or stops while the
// page is open says so. What the model wrote, and what it cannot do, follow below in plain terms.

import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { Checklist, type ChecklistStep, type StepState } from '../../components/checklist.component.tsx';
import { Checkbox, FormActions, SelectField, TextField } from '../../components/field.component.tsx';
import { Page, Panel, Properties, Section, Toolbar } from '../../components/page.component.tsx';
import { ErrorMessage, Loading } from '../../components/states.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useRefreshWhile } from '../../hooks/refresh.hook.ts';
import { connectionHref } from '../../navigation/links.navigation.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { humanise, plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { goToSignIn } from '../../utils/signInReturn.util.ts';
import { ApplicationSetup } from './beforeConnect.view.tsx';
import { chosenWay, ChooseSignIn, needsWay, SignInRefused, wayOf } from './signInWays.view.tsx';
import { Rows, SandboxSecrets } from './buildParts.view.tsx';
import { sayReason } from './testReasons.view.ts';
import { SettingsForm } from './settings.view.tsx';
import { TEST_CLASS } from './words.view.ts';
import styles from './connect.view.module.css';

type Build = Output<'getBuild'>;
type Stage = Build['stages'][number];
type Proposal = Build['proposals'][number];

interface ProbeFindings { objects?: { object: string; sampled: number }[]; dropped?: { object: string; reason: string }[]; empty?: string[]; sparse?: { object: string }[]; slow?: { object: string; reason: string }[]; correcting?: boolean; round?: number }
interface ConformFindings { runId?: string; passed?: number; failed?: number; failedClasses?: string[] }
interface WrittenFindings {
  section?: { address: string; pages: number; whole: boolean };
  cannot: { what: string; why: string }[];
  hosts: string[];
}

const SIGN_IN = new Set(['oauth2_code', 'oauth2_code_pkce']);

/** A stage's failure in plain words. */
function stopped(stage: Stage | undefined, provider: string): string {
  const errors = (stage?.errors ?? null) as { code?: string } | null;
  const code = errors?.code ?? 'build.internal';
  if (code === 'build.probe_empty') return `None of its objects could be read from ${provider}.`;
  // D327: a system's own pages, seen through its Silo Agent.
  if (code === 'build.pages_unreachable') return `Its address did not load through your Silo Agent. Check the agent is connected, its host has a browser named in its settings, and the address is among its targets.`;
  if (code === 'build.pages_no_tables') return `No list of records was found on ${provider}'s pages. Record a session in them instead: Connector code, Start from a recording.`;
  if (code === 'credential.missing') return `Its pages ask for a login: set its user name and password in Settings and credentials, then read it again.`;
  if (code === 'browser.expectation' || code === 'source.auth') return `${provider} did not accept the login: check its user name and password (and its authenticator secret, if it asks for a code), then read it again.`;
  if (code === 'build.all_left_out') return `Everything it reads needs a scope this connection connects without, as you chose. Once ${provider} allows it, press Ask for it again in Settings and credentials, then sign in or set it up again.`;
  if (code === 'build.conformance_timeout') return 'Its tests did not finish in time.';
  if (code === 'build.running') return 'It is already being read.';
  // D431: a refused sign-in, said as the system said it; corrected by Silo where it was the connector's to put right.
  const findings = (stage?.findings ?? null) as { signIn?: { said?: string; changes?: string[] }; dropped?: { said?: string }[] } | null;
  if (code === 'build.sign_in_corrected') {
    const changes = findings?.signIn?.changes ?? [];
    return `${provider} refused how Silo asked to sign in${findings?.signIn?.said !== undefined ? ` ("${findings.signIn.said}")` : ''}. Silo corrected it from ${provider}'s documentation${changes.length > 0 ? `: ${changes.join('; ')}` : ''}. Sign in again, then read it again.`;
  }
  // D433: setup steps a run showed wrong, corrected from the provider's pages and run again in the same setup.
  if (code === 'build.setup_corrected') {
    const setup = (stage?.findings ?? null) as { setup?: { said?: string | null; outside?: string[] } } | null;
    const outside = setup?.setup?.outside ?? [];
    const why = outside.length > 0 ? `its tool needed ${outside.join(', ')}, which Silo does not let it reach`
      : setup?.setup?.said != null ? `its tool said "${setup.setup.said}"` : 'a step of its tool failed';
    return `Setting it up at ${provider} stopped: ${why}. Silo corrected the steps from ${provider}'s pages and ran them again.`;
  }
  if (code === 'build.sign_in_refused') {
    const said = findings?.dropped?.find((d) => d.said !== undefined)?.said;
    return `${provider} refused the keys or sign-in given${said !== undefined ? `: "${said}"` : ''}. Check them at ${provider}, give them again, then read it again.`;
  }
  const said = sayReason('failed', `error:${code}`);
  return said.fix !== undefined ? `${said.says}. ${said.fix}` : `It stopped (${code.replaceAll('_', ' ')}). Try again; if it stops again, contact support.`;
}

/** The rows of the attempt the page shows: while it works, only those after the last attempt ended. */
function attemptOf(stages: readonly Stage[], running: boolean): Stage[] {
  if (!running) return [...stages];
  const ended = (s: Stage) => s.status === 'failed' || s.stage === 'propose_mapping' || s.stage === 'confirm' || s.stage === 'verify';
  let last = -1;
  stages.forEach((s, i) => { if (ended(s)) last = i; });
  return stages.slice(last + 1).filter((s) => s.stage !== 'parse');
}

function Proposals({ connectionId, proposals, done, named, sampled }: {
  connectionId: string; proposals: readonly Proposal[]; done: boolean;
  /** An object by its name on the page. */
  named: (object: string) => string;
  /** Records each object gave when read: one that gave none is not proposed by default, as nothing about it could be checked. */
  sampled: ReadonlyMap<string, number>;
}) {
  const say = useToast();
  const confirm = useMutation('confirmBuild', { invalidates: ['getBuild', 'listConnections', 'getConnection'] });
  const [decisions, setDecisions] = useState<Record<string, { accept: boolean; objectType: string; identifier: string }>>({});
  const empty = (p: Proposal) => sampled.get(p.object) === 0;
  const decision = (p: Proposal) => decisions[p.object] ?? { accept: !empty(p), objectType: p.objectType, identifier: p.identifier.join(', ') };
  const accepted = proposals.filter((p) => decision(p).accept).length;
  return (
    <div className={styles.stack} data-grow-host="">
      {proposals.map((p) => {
        const d = decision(p);
        const put = (change: Partial<typeof d>) => setDecisions({ ...decisions, [p.object]: { ...d, ...change } });
        return (
          <Panel key={p.object}>
            <div className={styles.stack} data-grow-host="">
              <Checkbox label={<>Make <strong>{named(p.object)}</strong> an object type</>} checked={d.accept} onChange={() => put({ accept: !d.accept })}
                hint={empty(p) ? 'No records came back when Silo read it, so nothing about it could be checked: left unticked. Tick it if you know the system holds records there.'
                  : `${plural(p.properties.length, 'property', 'properties')}${p.links.length > 0 ? `, ${plural(p.links.length, 'link')} to other types` : ''}; Silo is ${Math.round(p.confidence * 100)}% sure of it.`} />
              {d.accept ? (
                <div className={styles.split}>
                  <TextField label="Called" value={d.objectType} onChange={(e) => put({ objectType: e.target.value })} hint="What people will call one, such as Message." />
                  {p.identifier.length <= 1 ? (
                    <SelectField label="Told apart by" value={d.identifier} onChange={(e) => put({ identifier: e.target.value })}
                      hint="The field that is different for every one, such as its reference."
                      options={p.properties.map((x) => ({ value: x.field, label: x.property || humanise(x.field) }))} />
                  ) : (
                    <TextField label="Told apart by" value={d.identifier} onChange={(e) => put({ identifier: e.target.value })} hint="The fields that together are different for every one, separated by commas." />
                  )}
                </div>
              ) : null}
            </div>
          </Panel>
        );
      })}
      {confirm.error !== undefined ? <ErrorMessage error={confirm.error} /> : null}
      <FormActions>
        <Button variant="primary" pending={confirm.pending} blocked={confirm.blocked} disabled={done || accepted === 0} onClick={async () => {
          const r = await confirm.run({ params: { connectionId }, body: { decisions: proposals.map((p) => {
            const d = decision(p);
            return d.accept
              ? { object: p.object, accept: true, objectType: d.objectType.trim(), identifier: d.identifier.split(',').map((x) => x.trim()).filter(Boolean) }
              : { object: p.object, accept: false };
          }) } });
          if (r.ok) say(`${plural(accepted, 'object type')} confirmed`);
        }}>Confirm {plural(accepted, 'object type')}</Button>
      </FormActions>
    </div>
  );
}

/** What the model wrote, in plain terms: what it reads, where it connects, what it read to write it, and what it cannot do. */
function AboutIt({ stages, objects }: { stages: readonly Stage[]; objects: readonly { name: string; label: string | null }[] }) {
  const parse = stages.find((s) => s.stage === 'parse' && s.status === 'completed');
  const written = (parse?.findings as { written?: WrittenFindings } | null | undefined)?.written;
  return (
    <Section title="About this connector" description="Written by Silo from the system's documentation.">
      <Properties columns={1} items={[
        ['What it reads', objects.length === 0 ? '—' : objects.map((o) => o.label ?? o.name).join(', ')],
        written !== undefined && ['Where it connects', written.hosts.length === 0 ? '—' : written.hosts.map((h) => h.replace(/^https?:\/\//, '')).join(', ')],
        written?.section !== undefined && ['Documentation read', `${plural(written.section.pages, 'page')} at ${written.section.address.replace(/^https?:\/\//, '')}`],
      ]} />
      {written !== undefined && written.cannot.length > 0 ? (
        <details className={styles.disclosure}>
          <summary>What it cannot do yet ({written.cannot.length})</summary>
          <ul className={styles.plainList}>{written.cannot.map((c, i) => <li key={i}><strong>{c.what}.</strong> <span className={styles.muted}>{c.why}</span></li>)}</ul>
        </details>
      ) : null}
    </Section>
  );
}

/** A connection's build as steps to live, with a look at what it reads and what was written: on its connection's page, and the builder's. */
export function BuildSteps({ connectionId }: { connectionId: string }) {
  const say = useToast();
  const read = useQuery('getBuild', { params: { connectionId } });
  const b = read.data;
  useRefreshWhile(b?.running === true, read.refetch, 2000);
  const setup = useQuery('getConnectorSetup', b === undefined ? null : { params: { connectorId: b.connectorId }, query: { manifestId: b.manifest.id } });
  const connector = useQuery('getConnector', b === undefined ? null : { params: { connectorId: b.connectorId } });
  const readiness = useQuery('getOAuthReadiness', { params: { connectionId } });
  const connection = useQuery('getConnection', { params: { connectionId } });
  const runs = useQuery('listConformanceRuns', { params: { connectionId }, query: { limit: 1 } });
  const testing = runs.data?.runs[0]?.status === 'running';
  useRefreshWhile(b?.running === true || testing, runs.refetch, 2000);
  // A run that ends while the page is open is read into the build: one that passed after the build's own failed carries it on.
  const wasTesting = useRef(false);
  const refetchBuild = read.refetch;
  useEffect(() => {
    if (wasTesting.current && !testing) void refetchBuild();
    wasTesting.current = testing;
  }, [testing, refetchBuild]);
  const probe = useMutation('probeBuild', { invalidates: ['getBuild'] });
  const signIn = useMutation('startOAuthFlow');
  const change = useMutation('changeConnectionStatus', { invalidates: ['getBuild', 'getConnection', 'listConnections'] });
  const makeTypes = useMutation('deriveAndApplyOntology', { invalidates: ['getBuild', 'readOntology', 'readVocabulary', 'listOntologyProposals'] });
  const preview = useMutation('previewBuild');
  const [object, setObject] = useState('');
  const name = connector.data?.name ?? 'the connector';
  const provider = connector.data?.provider ?? 'the system';

  // A read that ends while the page is open says how it ended.
  const wasRunning = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    if (b === undefined) return;
    if (wasRunning.current === true && !b.running) {
      if (b.status === 'failed') say(`It stopped: ${b.stage === 'conform' ? 'its tests did not pass' : 'see the step that needs attention'}`);
      else if (b.stage === 'propose_mapping') say('Read and tested: confirm its object types next');
    }
    wasRunning.current = b.running;
  }, [b, say]);

  if (b === undefined) return read.status === 'error' ? <ErrorMessage error={read.error} onRetry={read.refetch} /> : <Loading label="Reading where it stands" />;

  // D430: where the system offers several ways to sign in, the way the person chose, once they have.
  const choosing = setup.data !== undefined && connection.data !== undefined && needsWay(setup.data, connection.data);
  const s = setup.data === undefined || connection.data === undefined ? setup.data : wayOf(setup.data, connection.data);
  const r = readiness.data;
  const view = attemptOf(b.stages, b.running);
  const lastIndex = (stage: Stage['stage']) => view.map((x) => x.stage).lastIndexOf(stage);
  // Reading is its probe and the reconciling after it (a description's build records only the latter): what follows counts only after it.
  const readAt = Math.max(lastIndex('probe'), lastIndex('reconcile'));
  const readRow = readAt < 0 ? undefined : view[readAt];
  const probeRow = lastIndex('probe') < 0 ? undefined : view[lastIndex('probe')];
  const after = (stage: Stage['stage']) => { const i = lastIndex(stage); return i > readAt ? view[i] : undefined; };
  const conformRow = after('conform');
  const proposeRow = after('propose_mapping');
  const confirmRow = after('confirm');
  const verifyRow = after('verify');
  const live = b.connectionStatus === 'active';
  const verified = b.connectionStatus === 'verified' || live;

  const startProbe = async () => {
    const out = await probe.run({ params: { connectionId } });
    if (out.ok) say(`Reading ${provider}: each step shows here as it happens`);
  };
  const startSignIn = async () => {
    const out = await signIn.run({ body: { connectionId } });
    if (out.ok) goToSignIn(out.data.authorisationUrl);
  };

  const steps: ChecklistStep[] = [];
  const before = () => steps.every((x) => x.state === 'done' || x.state === 'optional');

  steps.push({
    id: 'written', title: 'Written from the documentation', state: 'done',
    detail: s === undefined ? undefined : `It reads ${s.objects.map((o) => o.label ?? o.name).join(', ')} from ${provider}. More about it below.`,
  });

  if (setup.data?.authOptions != null && connection.data !== undefined) {
    const way = chosenWay(setup.data, connection.data);
    steps.push({
      id: 'way', title: 'How it signs in', state: way !== undefined ? 'done' : before() ? 'todo' : 'waiting',
      detail: way !== undefined ? undefined : `${provider} offers ${setup.data.authOptions.length} ways to sign in. Choose the one that suits you.`,
      body: <ChooseSignIn connection={connection.data} setup={setup.data} />,
    });
  }

  const oauth = !choosing && s !== undefined && SIGN_IN.has(s.auth.strategy);
  if (oauth && r !== undefined) {
    steps.push(r.client === 'none' ? {
      id: 'app', title: `Sign-in app at ${provider}`, state: 'todo',
      detail: `Silo signs in to ${provider} through an app your organisation makes there. Do these steps at ${provider}, then give Silo the app's client ID and secret.`,
      body: s !== undefined ? <ApplicationSetup setup={s} readiness={r} /> : undefined,
    } : {
      id: 'app', title: `Sign-in app at ${provider}`, state: 'done',
      detail: r.client === 'silo' ? 'Silo\'s own app for this connector.' : 'Your organisation\'s app is registered.',
    });
  }

  // Settings the connector needs before it can read (a tenant, a region): asked for here, beside the credentials.
  const unset = (s?.params ?? []).filter((p) => p.required && (connection.data?.parameters[p.name] ?? '') === '');
  if (s !== undefined && connection.data !== undefined && unset.length > 0) {
    steps.push({
      id: 'settings', title: 'Settings', state: before() ? 'todo' : 'waiting',
      detail: `${provider} needs ${unset.map((p) => p.label).join(', ')} before Silo can read it.`,
      body: before() ? <SettingsForm key={`s${connection.data.version}`} connection={connection.data} setup={s} /> : undefined,
    });
  }

  if (!choosing && s !== undefined && s.auth.strategy !== 'none') {
    const held = r?.credentials.fields ?? 0;
    const ready = before();
    if (oauth) {
      steps.push(held > 0 && (r?.credentials.refreshFailures ?? 0) === 0 ? {
        id: 'signed-in', title: `Signed in to ${provider}`, state: 'done', detail: 'Silo keeps the sign-in sealed and renews it itself.',
        action: <Button size="sm" pending={signIn.pending} onClick={() => void startSignIn()}>Sign in again</Button>,
      } : {
        id: 'signed-in', title: `Signed in to ${provider}`, state: held > 0 ? 'failed' : ready ? 'todo' : 'waiting',
        detail: held > 0 ? `Renewing the sign-in failed. Sign in to ${provider} again.` : `You go to ${provider} to allow access, then come back here.`,
        action: ready ? (
          <span className={styles.row}>
            <Button variant="primary" icon="external" pending={signIn.pending} blocked={signIn.blocked} onClick={() => void startSignIn()}>Sign in to {provider}</Button>
            {connection.data !== undefined ? <SignInRefused connection={connection.data} /> : null}
          </span>
        ) : undefined,
        body: signIn.error !== undefined ? <ErrorMessage error={signIn.error} /> : undefined,
      });
    } else {
      steps.push(held > 0 ? {
        id: 'signed-in', title: 'Credentials', state: 'done', detail: `${plural(held, 'credential')} sealed: Silo never shows them again.`,
      } : {
        id: 'signed-in', title: 'Credentials', state: ready ? 'todo' : 'waiting', detail: `Give the credentials ${provider} asks for.`,
        body: ready ? <SandboxSecrets connectionId={connectionId} fields={s.auth.fields} strategy={s.auth.strategy} provider={provider} /> : undefined,
      });
    }
  }

  // Reading the system: a sample of each object, the connector corrected from what came back.
  const probeFindings = (probeRow?.findings ?? null) as ProbeFindings | null;
  const readFindings = (readRow?.findings ?? null) as ProbeFindings | null;
  const reading = b.running && (readRow === undefined || (readRow.stage === 'probe' && conformRow === undefined));
  const readyToRead = before();
  let readState: StepState;
  let readDetail: ReactNode;
  // An object by the name the page gives it elsewhere, never its key.
  const named = (key: string) => s?.objects.find((x) => x.name === key)?.label ?? humanise(key);
  if (reading) {
    readState = 'running';
    readDetail = probeFindings?.correcting === true
      ? `Some objects came back empty or could not be read (${[...(probeFindings.dropped ?? []).map((d) => d.object), ...(probeFindings.empty ?? []), ...(probeFindings.sparse ?? []).map((x) => x.object)].map(named).join(', ')}): Silo is correcting the connector and reading again.`
      : <>Reading a sample of each object from {provider}{readRow?.startedAt != null ? <>, since <Time value={readRow.startedAt} /></> : null}. A system with many kinds of record, or one that asks Silo to slow down, can take several minutes. You can leave this page: it carries on, and the step shows here when it is done.</>;
  } else if (readRow?.status === 'failed') {
    readState = 'failed';
    const dropped = readFindings?.dropped ?? probeFindings?.dropped ?? [];
    readDetail = <>{stopped(readRow, provider)}{dropped.length > 0 ? <ul className={styles.plainList}>{dropped.map((d) => <li key={d.object}><strong>{named(d.object)}</strong>: {sayReason('failed', `error:${d.reason}`).says}</li>)}</ul> : null}</>;
  } else if (readRow !== undefined) {
    readState = 'done';
    const objects = (probeFindings?.objects ?? []).filter((o) => typeof o.sampled === 'number');
    const dropped = readFindings?.dropped ?? probeFindings?.dropped ?? [];
    readDetail = <>
      Read {objects.length > 0 ? objects.map((o) => `${named(o.object)} (${plural(o.sampled, 'record')})`).join(', ') : (s?.objects ?? []).map((o) => o.label ?? o.name).join(', ')}.
      {(probeFindings?.slow ?? []).length > 0 ? ` Not read yet, as ${provider} asked Silo to slow down: ${(probeFindings?.slow ?? []).map((x) => named(x.object)).join(', ')}. ${(probeFindings?.slow ?? []).length === 1 ? 'It is' : 'They are'} kept, and read again when the tests run; if ${(probeFindings?.slow ?? []).length === 1 ? 'it is' : 'they are'} still refused, press Read it again later.` : ''}
      {objects.some((o) => o.sampled === 0) ? ` No records came back from ${objects.filter((o) => o.sampled === 0).map((o) => named(o.object)).join(', ')}: Silo could not check what ${objects.filter((o) => o.sampled === 0).length === 1 ? 'it holds' : 'they hold'}, so ${objects.filter((o) => o.sampled === 0).length === 1 ? 'it is' : 'they are'} not proposed as object types. If the system has records there, press Read it again.` : ''}
      {dropped.length > 0 ? ` Left out, as they could not be read: ${dropped.map((d) => { const why = sayReason('failed', `error:${d.reason}`).says; return `${named(d.object)} (${why.charAt(0).toLowerCase()}${why.slice(1)})`; }).join(', ')}.` : ''}
    </>;
  } else {
    readState = readyToRead ? 'todo' : 'waiting';
    readDetail = `Silo reads a few records of each object, corrects the connector from what comes back, then tests it. Nothing in ${provider} changes.`;
  }
  steps.push({
    id: 'read', title: `Read ${provider}`, state: readState, detail: readDetail,
    action: readState === 'running' ? undefined : (readyToRead && !verified ? (
      <Button variant={readState === 'done' ? 'secondary' : 'primary'} icon="play" pending={probe.pending} blocked={probe.blocked} disabled={b.running} onClick={() => void startProbe()}>
        {readRow === undefined ? `Read ${provider}` : 'Read it again'}
      </Button>
    ) : undefined),
    body: probe.error !== undefined ? <ErrorMessage error={probe.error} /> : undefined,
  });

  // Its tests.
  const conform = (conformRow?.findings ?? null) as ConformFindings | null;
  const run = runs.data?.runs[0];
  let testState: StepState;
  let testDetail: ReactNode;
  let testAction: ReactNode;
  if (b.running && !reading && conformRow === undefined) {
    testState = 'running';
    testDetail = run?.status === 'running' ? `Testing reading, paging and errors: ${plural(run.passedCount + run.failedCount, 'test')} done so far.` : 'Testing reading, paging and errors.';
    testAction = run?.status === 'running' ? <LinkButton href={hrefWith('/connect/connections/', { connection: connectionId, tab: 'tests', run: run.id })}>Watch them</LinkButton> : undefined;
  } else if (conformRow?.status === 'failed') {
    testState = 'failed';
    testDetail = conform?.failedClasses !== undefined && conform.failedClasses.length > 0
      ? `Its tests did not pass: ${conform.failedClasses.map((c) => (TEST_CLASS as Record<string, string>)[c]?.toLowerCase() ?? c).join(', ')}. The run says what to do; read it again once that is done.`
      : stopped(conformRow, provider);
    testAction = conform?.runId !== undefined ? <LinkButton href={hrefWith('/connect/connections/', { connection: connectionId, tab: 'tests', run: conform.runId })}>See what to do</LinkButton> : undefined;
  } else if (conformRow !== undefined) {
    testState = 'done';
    testDetail = `Passed${conform?.passed !== undefined ? ` ${plural(conform.passed, 'test')}` : ''}.`;
    testAction = conform?.runId !== undefined ? <LinkButton size="sm" href={hrefWith('/connect/connections/', { connection: connectionId, tab: 'tests', run: conform.runId })}>See them</LinkButton> : undefined;
  } else {
    testState = 'waiting';
    testDetail = 'Run once it is read: Silo checks it reads, pages and understands the system\'s errors.';
  }
  steps.push({ id: 'tests', title: 'Tests', state: testState, detail: testDetail, action: testAction });

  // Its object types, proposed from what was read, confirmed here.
  const proposed = proposeRow !== undefined && b.proposals.length > 0;
  const confirmed = confirmRow !== undefined;
  const confirmedTypes = ((confirmRow?.findings ?? null) as { confirmed?: { objectType: string }[] } | null)?.confirmed ?? [];
  steps.push(confirmed ? {
    id: 'types', title: 'Object types', state: 'done',
    detail: confirmedTypes.length > 0 ? `Confirmed: ${confirmedTypes.map((t) => t.objectType).join(', ')}.` : 'Confirmed.',
  } : {
    id: 'types', title: 'Object types', state: proposed ? 'todo' : 'waiting',
    detail: proposed
      ? 'Silo proposes an object type for each thing it reads, with what people will call it and what tells one apart. Correct any, untick what you do not want, then confirm.'
      : 'Proposed once it is read and tested: what people will query, and what Ask answers about.',
    body: proposed ? <Proposals connectionId={connectionId} proposals={b.proposals} done={confirmed} named={named}
      sampled={new Map((probeFindings?.objects ?? []).filter((o) => typeof o.sampled === 'number').map((o) => [o.object, o.sampled]))} /> : undefined,
  });

  // Live.
  const verifyFailed = verifyRow?.status === 'failed';
  // D379: confirmed, its objects became object types at once, or a draft waits for someone, and says why.
  const types = (verifyRow?.findings as { types?: { outcome: string; proposalId: string | null; reason: string | null } } | null)?.types;
  const proposalLink = (id: string | null) => (id === null ? null : <Link href={hrefWith('/ontology/proposals/', { proposal: id })}>the draft</Link>);
  const makeNow = (
    <Button pending={makeTypes.pending} blocked={makeTypes.blocked} onClick={async () => {
      const out = await makeTypes.run({ body: { connectionId } });
      if (!out.ok) return;
      say(out.data.outcome === 'applied' ? 'Object types made and applied: people can find and ask about them'
        : out.data.outcome === 'nothing_new' ? 'Everything it reads is an object type already' : 'Object types drafted: they wait for review');
    }}>Make them now</Button>
  );
  if (verifyRow?.status === 'completed' && types !== undefined) {
    steps.push(types.outcome === 'applied' || types.outcome === 'nothing_new' ? {
      id: 'types', title: 'Object types', state: 'done',
      detail: <>{types.outcome === 'applied' ? 'Made from what it reads and applied' : 'Everything it reads is an object type'}: people can find, query and ask about them. <Link href="/ontology/model/">See them</Link>.</>,
    } : types.outcome === 'awaiting_review' ? {
      id: 'types', title: 'Object types', state: 'waiting',
      detail: <>Drafted, and waiting for {types.reason === 'second_reviewer' ? 'a second person, as this connection asks' : types.reason === 'not_permitted' ? 'someone who may change the model' : 'someone who may manage the model, as it changes what exists'} to apply {proposalLink(types.proposalId) ?? 'them'}.</>,
    } : {
      id: 'types', title: 'Object types', state: 'failed',
      detail: `They were not made automatically (${(types.reason ?? 'an error').replaceAll('_', ' ')}). Make them now, or from the Ontology.`,
      action: makeNow, body: makeTypes.error !== undefined ? <ErrorMessage error={makeTypes.error} /> : undefined,
    });
  }
  steps.push(live ? {
    id: 'live', title: 'Live', state: 'done',
    detail: <>People can query its objects, and Ask can answer from them. <Link href={connectionHref(connectionId)}>Its connection</Link>.</>,
  } : verifyFailed ? {
    id: 'live', title: 'Live', state: 'failed',
    detail: 'Someone who may verify connectors has to confirm it before it goes live: ask an admin to open its connection and confirm it.',
  } : {
    id: 'live', title: 'Live', state: verified ? 'todo' : 'waiting',
    detail: verified ? `Make ${name} live: people can then query it, and Ask answer from it.` : 'Once its object types are confirmed.',
    action: verified ? (
      <Button variant="primary" pending={change.pending} blocked={change.blocked} onClick={async () => {
        if (connection.data === undefined) return;
        const out = await change.run({ params: { connectionId }, body: { move: 'activate', version: connection.data.version } });
        if (out.ok) say(`${name} is live`);
      }}>Make it live</Button>
    ) : undefined,
    body: change.error !== undefined ? <ErrorMessage error={change.error} /> : undefined,
  });

  const next = steps.find((x) => x.state === 'todo' || x.state === 'failed');
  const tone = live ? 'ok' : b.running || testing ? 'info' : next?.state === 'failed' ? 'danger' : 'warn';
  const said = live ? 'Live' : b.running || testing ? 'Working' : next?.state === 'failed' ? 'Needs attention' : 'Your move';
  return (
    <>
      <Section title={`Connecting ${name}`}
        description={b.running ? `Silo is reading and testing it. You can leave this page: it carries on, and tells you when it is done.`
          : `From ${provider}'s documentation to live. The next step is marked, and says what it needs.`}
        actions={<Badge tone={tone}>{said}</Badge>}>
        <Checklist label={`Connecting ${name}`} steps={steps} />
      </Section>
      {s !== undefined && s.objects.length > 0 && readRow !== undefined && readRow.status === 'completed' ? (
        <Section title="Look at what it reads" description="A few records, read now and shown only to you. Silo keeps none of them.">
          <Toolbar end={<Button pending={preview.pending} blocked={preview.blocked} disabled={object === ''} onClick={() => void preview.run({ params: { connectionId }, body: { object, limit: 10 } })}>Read 10</Button>}>
            <SelectField label="Object" value={object} onChange={(e) => setObject(e.target.value)} placeholder="Choose one" options={s.objects.map((o) => ({ value: o.name, label: o.label ?? o.name }))} />
          </Toolbar>
          {preview.error !== undefined ? <ErrorMessage error={preview.error} /> : null}
          {preview.data !== undefined ? <Rows rows={preview.data.rows} label={`Records of ${object}`} /> : null}
        </Section>
      ) : null}
      <AboutIt stages={b.stages} objects={s?.objects ?? []} />
    </>
  );
}

/** The builder's page for a build: its steps, and the way to its connection and to the connector by hand. */
export function BuildPage({ connectionId }: { connectionId: string }) {
  const read = useQuery('getBuild', { params: { connectionId } });
  const connector = useQuery('getConnector', read.data === undefined ? null : { params: { connectorId: read.data.connectorId } });
  usePageContext({ scope: { kind: 'page', page: 'connect' }, scopeLabel: connector.data?.name ?? 'A connector build' });
  return (
    <Page title={connector.data?.name ?? 'Connector build'} crumbs={[{ label: 'Connections' }, { label: 'Connector builder', href: '/connect/builder/' }]}
      actions={read.data === undefined ? undefined : <>
        <LinkButton href={connectionHref(connectionId)}>Its connection</LinkButton>
        <LinkButton href={hrefWith('/connect/builder/', { edit: read.data.connectorId, connection: connectionId })} icon="edit">Edit the connector</LinkButton>
      </>}>
      <BuildSteps connectionId={connectionId} />
    </Page>
  );
}
