'use client';

// A connection's setting up as steps (D369), on its overview until it is active: its connector,
// its settings, the sign-in app its organisation makes at the provider, its sign-in or
// credentials, its tests, its confirmation, the object types people query and Ask answers
// about, and activation. Each step says whether it is done, running, waiting on an earlier one
// or failed, and gives its one action: the next to do is marked. A connector the AI builder is
// still writing sends its probing, tests and confirmation to the build, where they happen.

import Link from 'next/link';
import type { Output } from '../../api/client.api.ts';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { Checklist, type ChecklistStep, type StepState } from '../../components/checklist.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { useRefreshWhile } from '../../hooks/refresh.hook.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { BuildSteps } from './build.view.tsx';
import { TEST_CLASS, type Connection } from './words.view.ts';
import { chosenWay, needsWay, wayOf } from './signInWays.view.tsx';

type Setup = Output<'getConnectorSetup'>;

const ALL_CLASSES = ['read', 'pagination', 'filter_pushdown', 'error'] as const;

/** Whether a connection's steps are still being set up: until it is active. */
export const settingUp = (connection: Connection): boolean => connection.status === 'draft' || connection.status === 'probing' || connection.status === 'verified';

export function SetupSteps({ connection, setup }: { connection: Connection; setup: Setup | undefined }) {
  const say = useToast();
  const [, set] = useParams();
  const readiness = useQuery('getOAuthReadiness', { params: { connectionId: connection.id } });
  const runs = useQuery('listConformanceRuns', { params: { connectionId: connection.id }, query: { limit: 1 } });
  const latest = runs.data?.runs[0];
  useRefreshWhile(latest?.status === 'running', runs.refetch);
  const draftConnector = setup !== undefined && /-draft\.\d+$/.test(setup.version);
  const build = useQuery('getBuild', draftConnector ? { params: { connectionId: connection.id } } : null);
  const change = useMutation('changeConnectionStatus', { invalidates: ['getConnection', 'listConnections'] });
  const start = useMutation('startConformanceRun', { invalidates: ['listConformanceRuns'] });
  const building = build.data !== undefined;
  // D372: a connector Silo is still writing is finished here, on its connection's page: the build's own steps.
  const provider = connection.provider;
  const toTab = (tab: string, run?: string) => set({ tab, run: run ?? undefined });
  const toBuild = <LinkButton variant="primary" href={hrefWith('/connect/builder/', { build: connection.id })}>Continue in the builder</LinkButton>;

  const moveTo = async (move: 'confirm' | 'activate') => {
    const r = await change.run({ params: { connectionId: connection.id }, body: { move, version: connection.version } });
    if (r.ok) say(move === 'confirm' ? `${connection.name} confirmed` : `${connection.name} is active: people can query it`);
  };
  const runTests = async () => {
    // A draft is moved to testing first: the tests refuse a draft.
    if (connection.status === 'draft') {
      const moved = await change.run({ params: { connectionId: connection.id }, body: { move: 'probe', version: connection.version } });
      if (!moved.ok) return;
    }
    const r = await start.run({ body: { connectionId: connection.id, classes: [...ALL_CLASSES], trigger: 'manual' } });
    if (r.ok) {
      say('Tests started: results appear as each one finishes');
      toTab('tests', r.data.id);
    }
  };

  if (building) return <BuildSteps connectionId={connection.id} />;

  const steps: ChecklistStep[] = [];
  const mark = (step: ChecklistStep) => steps.push(step);
  const before = () => steps.every((s) => s.state === 'done' || s.state === 'optional');

  mark({
    id: 'connector', title: 'Connector', state: 'done',
    detail: draftConnector
      ? `Written by Silo from ${provider}'s documentation: a draft, version ${setup!.version}, until its object types are confirmed.`
      : setup === undefined ? undefined : `${connection.trustTier === 'certified' ? 'Certified by Silo' : 'Your organisation\'s'}, version ${setup.version}, over ${setup.protocol.toUpperCase()}.`,
  });

  if (setup !== undefined && setup.params.length > 0) {
    const missing = setup.params.filter((p) => p.required && (connection.parameters[p.name] ?? '').trim() === '');
    mark(missing.length > 0
      ? { id: 'settings', title: 'Settings', state: 'todo', detail: `It needs ${missing.map((p) => p.label).join(', ')}.`, action: <Button onClick={() => toTab('setup')}>Fill them in</Button> }
      : { id: 'settings', title: 'Settings', state: 'done', detail: 'Its settings are in.' });
  }

  // D430: where the system offers several ways to sign in, the person chooses one before anything is given for it.
  const choosing = setup !== undefined && needsWay(setup, connection);
  if (setup !== undefined && setup.authOptions !== null) {
    const way = chosenWay(setup, connection);
    mark(way === undefined
      ? { id: 'way', title: 'How it signs in', state: before() ? 'todo' : 'waiting', detail: `${provider} offers ${setup.authOptions.length} ways to sign in. Choose the one that suits you.`, action: <Button onClick={() => toTab('setup')}>Choose</Button> }
      : { id: 'way', title: 'How it signs in', state: 'done', detail: `${way.label}. ${way.about}` });
  }
  const r = readiness.data;
  if (r?.signsIn === true) {
    mark(r.client === 'none' ? {
      id: 'app', title: `Sign-in app at ${provider}`, state: before() ? 'todo' : 'waiting',
      detail: <>Silo signs in to {provider} through an app your organisation makes there. <em>Before you connect</em>, in Settings and credentials, says how, and what to paste where.</>,
      action: <Button onClick={() => toTab('setup')}>Set it up</Button>,
    } : {
      id: 'app', title: `Sign-in app at ${provider}`, state: 'done',
      detail: r.client === 'silo' ? 'Silo\'s own app for this connector.' : r.client === 'dynamic' ? `Registered with ${provider} automatically.` : `Your organisation's app${r.tokenOrigin !== null ? ` at ${r.tokenOrigin}` : ''}.`,
    });
  }

  const auth = setup === undefined || choosing ? undefined : wayOf(setup, connection).auth.strategy;
  const oauth = r?.signsIn === true;
  if (auth !== undefined && auth !== 'none') {
    if (connection.credentialCustody === 'agent') {
      mark({ id: 'credentials', title: 'Credentials', state: 'done', detail: 'Kept on the Silo Agent\'s host: Silo holds none.' });
    } else if (r === undefined) {
      if (readiness.status !== 'error') mark({ id: 'credentials', title: oauth ? 'Signed in' : 'Credentials', state: 'waiting', detail: 'Checking what it holds…' });
    } else if (r.credentials.fields === 0) {
      mark({
        id: 'credentials', title: oauth ? `Signed in to ${provider}` : 'Credentials', state: before() ? 'todo' : 'waiting',
        detail: oauth ? `Sign in to ${provider} and allow access: Silo keeps the token it is given, sealed.` : 'Give the credentials its connector asks for: Silo seals them and never shows them again.',
        action: <Button onClick={() => toTab('setup')}>{oauth ? 'Sign in' : 'Give them'}</Button>,
      });
    } else if (r.credentials.refreshFailures > 0) {
      mark({
        id: 'credentials', title: oauth ? `Signed in to ${provider}` : 'Credentials', state: 'failed',
        detail: `Renewing its sign-in failed. Sign in to ${provider} again.`, action: <Button onClick={() => toTab('setup')}>Sign in again</Button>,
      });
    } else {
      mark({
        id: 'credentials', title: oauth ? `Signed in to ${provider}` : 'Credentials', state: 'done',
        detail: oauth ? 'Signed in. Silo renews the sign-in itself.' : `${r.credentials.fields} ${r.credentials.fields === 1 ? 'credential' : 'credentials'} sealed.`,
      });
    }
  }

  const passed = latest !== undefined && latest.status === 'completed' && latest.gate.verified;
  const ready = before();
  if (building) {
    const state: StepState = latest?.status === 'running' ? 'running' : passed ? 'done' : latest !== undefined ? 'failed' : ready ? 'todo' : 'waiting';
    mark({
      id: 'tests', title: 'Probe and tests', state,
      detail: state === 'failed'
        ? `Its last tests did not pass (${latest!.gate.failedClasses.map((c) => TEST_CLASS[c]).join(', ')}). The build probes it again, corrects what fails, and tests it again.`
        : 'The build reads a little of each object, corrects what fails, works out their fields and runs its tests. Nothing in the system changes.',
      action: ready ? toBuild : undefined,
    });
  } else if (latest?.status === 'running') {
    mark({
      id: 'tests', title: 'Tests', state: 'running',
      detail: `Running: ${latest.passedCount + latest.failedCount} done so far. Each object is read a little, then whole: up to a minute an object.`,
      action: <Button onClick={() => toTab('tests', latest.id)}>Watch them</Button>,
    });
  } else if (passed) {
    mark({ id: 'tests', title: 'Tests', state: 'done', detail: <>Passed <Time value={latest.completedAt!} />.</>, action: <Button onClick={() => toTab('tests', latest.id)}>See them</Button> });
  } else if (latest !== undefined) {
    mark({
      id: 'tests', title: 'Tests', state: 'failed',
      detail: latest.status === 'abandoned' ? 'The last run stopped before it finished. Run them again.'
        : `The last run did not pass: ${latest.gate.failedClasses.map((c) => TEST_CLASS[c].toLowerCase()).join(', ')}. Its page says what to do.`,
      action: <>
        <Button onClick={() => toTab('tests', latest.id)}>See what to do</Button>
        <Button variant="primary" icon="play" pending={start.pending || change.pending} blocked={start.blocked} onClick={() => void runTests()}>Run again</Button>
      </>,
    });
  } else {
    mark({
      id: 'tests', title: 'Tests', state: ready ? 'todo' : 'waiting',
      detail: 'Silo reads a little from each object, pages through it, and checks the system\'s errors are understood. Nothing in the system changes.',
      action: ready ? <Button variant="primary" icon="play" pending={start.pending || change.pending} blocked={start.blocked} onClick={() => void runTests()}>Run its tests</Button> : undefined,
    });
  }

  const confirmed = connection.status === 'verified';
  mark(confirmed ? { id: 'confirm', title: 'Confirmed', state: 'done', detail: 'Someone who may verify connectors confirmed it.' } : {
    id: 'confirm', title: building ? 'Object types confirmed' : 'Confirmed', state: passed && connection.status === 'probing' ? 'todo' : 'waiting',
    detail: building
      ? 'In the build: check what each object read, and confirm the object types Silo proposes for them. That confirms the connection.'
      : 'Once its tests pass, someone who may verify connectors confirms it.',
    action: passed && connection.status === 'probing'
      ? (building ? toBuild : <Button variant="primary" pending={change.pending} blocked={change.blocked} onClick={() => void moveTo('confirm')}>Confirm it</Button>)
      : undefined,
  });

  if (!building) {
    mark({
      id: 'types', title: 'Object types', state: 'optional',
      detail: <>Map what it reads to object types, so people can query them and Ask can answer questions about them. <Link href={`/ontology/derive/?connection=${connection.id}`}>Derive types from it</Link>.</>,
    });
  }

  mark({
    id: 'active', title: 'Active', state: confirmed ? 'todo' : 'waiting',
    detail: 'Activating it lets people query it, and Ask answer from it.',
    action: confirmed ? <Button variant="primary" pending={change.pending} blocked={change.blocked} onClick={() => void moveTo('activate')}>Activate</Button> : undefined,
  });

  const error = change.error ?? start.error;
  return (
    <Section title="Setting it up" description="What is done, what is next, and what is waiting on an earlier step.">
      <Checklist label={`Setting up ${connection.name}`} steps={steps} />
      {error !== undefined ? <ErrorMessage error={error} /> : null}
    </Section>
  );
}
