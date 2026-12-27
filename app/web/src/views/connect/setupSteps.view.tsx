'use client';

// A connection's setting up as steps (D369), on its overview until it is active: its connector,
// its settings, the sign-in app its organisation makes at the provider, its sign-in or
// credentials, its tests, its confirmation, the object types people query and Ask answers
// about, and activation. Each step says whether it is done, running, waiting on an earlier one
// or failed, and gives its one action: the next to do is marked. A connector the AI builder is
// still writing sends its probing, tests and confirmation to the build, where they happen.

import Link from 'next/link';
import { useState } from 'react';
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
import { plural } from '../../utils/format.util.ts';
import { BuildSteps } from './build.view.tsx';
import { TEST_CLASS, type Connection } from './words.view.ts';
import { chosenWay, needsWay, wayOf } from './signInWays.view.tsx';

type Setup = Output<'getConnectorSetup'>;

export const ALL_CLASSES = ['read', 'pagination', 'filter_pushdown', 'error'] as const;

/** Whether a connection's steps are still being set up: until it is active. */
export const settingUp = (connection: Connection): boolean => connection.status === 'draft' || connection.status === 'probing' || connection.status === 'verified';

/**
 * ENG-751: while tests asked to connect it are running, or have passed and Silo is confirming and activating it, its
 * latest run and the connection are read again every few seconds, on whichever of its tabs the person is: Silo changes
 * the connection in the background, and a page holding the old one would send its old version with the next change.
 */
export function useFollowConnecting(connection: Connection | undefined, refetchConnection: () => void): void {
  const runs = useQuery('listConformanceRuns', connection !== undefined && settingUp(connection) ? { params: { connectionId: connection.id }, query: { limit: 1 } } : null);
  const latest = runs.data?.runs[0];
  const asked = latest !== undefined && latest.thenConnect && connection !== undefined && settingUp(connection);
  useRefreshWhile(asked && latest.status === 'running', runs.refetch, 3000);
  useRefreshWhile(asked && (latest.status === 'running' || (latest.status === 'completed' && latest.gate.verified)), refetchConnection, 3000);
}

/** Whether every setting its connector needs is in, so its tests can be run. */
export const settingsIn = (connection: Connection, setup: Setup): boolean =>
  setup.params.every((p) => !p.required || (connection.parameters[p.name] ?? '').trim() !== '');

/**
 * ENG-751: from credentials to live in one action, wherever it is asked for (the steps, the credentials just saved, a
 * sign-in just made): a draft is moved to testing, the tests run, and once they pass Silo confirms and activates it as
 * the person (where they may), then models it and links it to the other systems.
 */
export function useTestAndConnect(connection: Connection) {
  const say = useToast();
  const change = useMutation('changeConnectionStatus', { invalidates: ['getConnection', 'listConnections'] });
  const start = useMutation('startConformanceRun', { invalidates: ['listConformanceRuns'] });
  const run = async (): Promise<boolean> => {
    if (connection.status === 'draft') {
      const moved = await change.run({ params: { connectionId: connection.id }, body: { move: 'probe', version: connection.version } });
      if (!moved.ok) return false;
    }
    const r = await start.run({ body: { connectionId: connection.id, classes: [...ALL_CLASSES], trigger: 'manual', thenConnect: true } });
    if (r.ok) say(`Testing ${connection.name}: once the tests pass, Silo connects it and starts working out what it holds`);
    return r.ok;
  };
  return { run, pending: change.pending || start.pending, blocked: start.blocked, error: change.error ?? start.error };
}

export function SetupSteps({ connection, setup }: { connection: Connection; setup: Setup | undefined }) {
  const say = useToast();
  const [, set] = useParams();
  const readiness = useQuery('getOAuthReadiness', { params: { connectionId: connection.id } });
  const runs = useQuery('listConformanceRuns', { params: { connectionId: connection.id }, query: { limit: 1 } });
  const latest = runs.data?.runs[0];
  useRefreshWhile(latest?.status === 'running', runs.refetch);
  // ENG-751: tests asked to connect it, passed: Silo confirms and activates it now; the page follows until it is live.
  // The connection page (every tab) keeps the connection fresh meanwhile (useFollowConnecting).
  const connecting = latest !== undefined && latest.thenConnect && latest.status === 'completed' && latest.gate.verified && settingUp(connection);
  // ENG-766: only the organisation's own connector is one Silo may still be writing: a shared connector can be another
  // organisation's draft, and its builder's steps are not this organisation's to take.
  const draftConnector = connection.trustTier === 'private' && setup !== undefined && /-draft\.\d+$/.test(setup.version);
  const build = useQuery('getBuild', draftConnector ? { params: { connectionId: connection.id } } : null);
  const change = useMutation('changeConnectionStatus', { invalidates: ['getConnection', 'listConnections'] });
  const start = useMutation('startConformanceRun', { invalidates: ['listConformanceRuns'] });
  // ENG-768: a database connected from its own tables: they are read, as the login given, before it is tested.
  const tables = useMutation('readDatabaseTables', { invalidates: ['getConnection', 'listConnections', 'getConnectorSetup'] });
  const [readOut, setReadOut] = useState<Output<'readDatabaseTables'> | undefined>(undefined);
  const building = build.data !== undefined;
  // D372: a connector Silo is still writing is finished here, on its connection's page: the build's own steps.
  const provider = connection.provider;
  const toTab = (tab: string, run?: string) => set({ tab, run: run ?? undefined });
  const toBuild = <LinkButton variant="primary" href={hrefWith('/connect/builder/', { build: connection.id })}>Continue in the builder</LinkButton>;

  const moveTo = async (move: 'confirm' | 'activate') => {
    const r = await change.run({ params: { connectionId: connection.id }, body: { move, version: connection.version } });
    if (r.ok) say(move === 'confirm' ? `${connection.name} confirmed` : `${connection.name} is active: people can query it`);
  };
  /**
   * ENG-751: one action from here to live. The tests run; once they pass, Silo confirms and activates it as the person who
   * asked (where they may), then models it and links it to the other systems. A run on its own says how it went.
   */
  const runTests = async (thenConnect: boolean) => {
    // A draft is moved to testing first: the tests refuse a draft.
    if (connection.status === 'draft') {
      const moved = await change.run({ params: { connectionId: connection.id }, body: { move: 'probe', version: connection.version } });
      if (!moved.ok) return;
    }
    const r = await start.run({ body: { connectionId: connection.id, classes: [...ALL_CLASSES], trigger: 'manual', ...(thenConnect ? { thenConnect: true } : {}) } });
    if (r.ok) {
      if (thenConnect) {
        say(`Testing ${connection.name}: once the tests pass, Silo connects it and starts working out what it holds`);
        void runs.refetch();
      } else {
        say('Tests started: results appear as each one finishes');
        toTab('tests', r.data.id);
      }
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
      : setup === undefined ? undefined : setup.sourceRoute === 'database' ? `Made from your ${provider} database's own tables, read through your Silo Agent: version ${setup.version}.`
      : `${connection.trustTier === 'certified' ? 'Certified by Silo' : connection.trustTier === 'shared'
        ? 'Built by another organisation and shared; not checked by Silo' : 'Your organisation\'s'}, version ${setup.version}, over ${setup.protocol.toUpperCase()}.`,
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

  if (setup?.sourceRoute === 'database') {
    const awaiting = setup.objects.some((o) => o.name === 'catalogue_columns');
    const readTables = async () => {
      const r = await tables.run({ params: { connectionId: connection.id }, body: {} });
      if (!r.ok) return;
      setReadOut(r.data);
      say(`Read ${plural(r.data.tables, 'table')}${r.data.leftOut.length > 0 ? `; ${r.data.leftOut.length} left out` : ''}: test and connect it next`);
    };
    const leftOut = readOut === undefined || readOut.leftOut.length === 0 ? null : (
      <> Left out: {readOut.leftOut.slice(0, 8).map((t) => `${t.table} (${t.why === 'no_key' ? 'no primary key' : t.why === 'no_columns' ? 'no columns' : 'over the 500 one connector holds'})`).join(', ')}
        {readOut.leftOut.length > 8 ? `, and ${readOut.leftOut.length - 8} more` : ''}.</>
    );
    mark(awaiting ? {
      id: 'tables', title: 'Its tables', state: before() ? 'todo' : 'waiting',
      detail: 'Silo reads the tables, columns and keys the database declares, through your Silo Agent and as the login you gave, and makes its connector from them: a table with a primary key becomes something people can find and ask about. Nothing in the database changes.',
      action: before() ? <Button variant="primary" icon="table" pending={tables.pending} blocked={tables.blocked} onClick={() => void readTables()}>Read its tables</Button> : undefined,
    } : {
      id: 'tables', title: 'Its tables', state: 'done',
      detail: <>{plural(setup.objects.length, 'table')} read from the database, each with its columns and the links its keys declare.{leftOut}</>,
      action: <Button variant="ghost" pending={tables.pending} blocked={tables.blocked} onClick={() => void readTables()}>Read them again</Button>,
    });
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
      detail: `Running: ${latest.passedCount + latest.failedCount} done so far. Each object is read a little, then whole: up to a minute an object.${latest.thenConnect ? ' Once they pass, Silo connects it.' : ''}`,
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
        <Button variant="primary" icon="play" pending={start.pending || change.pending} blocked={start.blocked} onClick={() => void runTests(true)}>Test and connect again</Button>
        {/* ENG-766: a connector it did not write is not Silo's to correct here; it can write the organisation its own. */}
        {connection.trustTier !== 'private' ? (
          <LinkButton variant="ghost" href={hrefWith('/connect/connections/', { new: '1', q: provider, write: '1' })}>Have Silo write your own</LinkButton>
        ) : null}
      </>,
    });
  } else {
    mark({
      id: 'tests', title: 'Test and connect', state: ready ? 'todo' : 'waiting',
      detail: 'Silo reads a little from each object, pages through it, and checks the system\'s errors are understood; once that passes, it confirms the connection, makes it live, models what it holds and finds how it links to your other systems. Nothing in the system changes.',
      action: ready ? <>
        <Button variant="primary" icon="play" pending={start.pending || change.pending} blocked={start.blocked} onClick={() => void runTests(true)}>Test and connect it</Button>
        <Button variant="ghost" pending={start.pending || change.pending} blocked={start.blocked} onClick={() => void runTests(false)}>Only run the tests</Button>
      </> : undefined,
    });
  }

  const confirmed = connection.status === 'verified';
  mark(connecting ? { id: 'confirm', title: 'Confirming and making it live', state: 'running', detail: 'Its tests passed: Silo is confirming it and making it live, as you asked.' }
    : confirmed ? { id: 'confirm', title: 'Confirmed', state: 'done', detail: 'Someone who may verify connectors confirmed it.' } : {
    id: 'confirm', title: building ? 'Object types confirmed' : 'Confirmed', state: passed && connection.status === 'probing' ? 'todo' : 'waiting',
    detail: building
      ? 'In the build: check what each object read, and confirm the object types Silo proposes for them. That confirms the connection.'
      : 'Once its tests pass, someone who may verify connectors confirms it.',
    action: passed && connection.status === 'probing'
      ? (building ? toBuild : <Button variant="primary" pending={change.pending} blocked={change.blocked} onClick={() => void moveTo('confirm')}>Confirm it</Button>)
      : undefined,
  });

  mark({
    id: 'active', title: 'Active', state: connecting ? 'running' : confirmed ? 'todo' : 'waiting',
    detail: 'Activating it lets people query it, and Ask answer from it.',
    action: confirmed && !connecting ? <Button variant="primary" pending={change.pending} blocked={change.blocked} onClick={() => void moveTo('activate')}>Activate</Button> : undefined,
  });

  // ENG-751: what Silo does on its own once it is live, said before it happens, so nothing after this is a surprise.
  if (!building) {
    mark({
      id: 'understood', title: 'Modelled and linked', state: 'waiting',
      detail: 'Once it is live, Silo makes its object types and finds how its records link to your other systems, testing each link against the data. Its page follows how far it has got.',
    });
  }

  const error = change.error ?? start.error ?? tables.error;
  return (
    <Section title="Setting it up" description="What is done, what is next, and what is waiting on an earlier step.">
      <Checklist label={`Setting up ${connection.name}`} steps={steps} />
      {error !== undefined ? <ErrorMessage error={error} /> : null}
    </Section>
  );
}
