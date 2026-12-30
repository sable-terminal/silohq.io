'use client';

// One connection (spec 14.7, 15, 17, 18): where it stands and what moves it on; its settings
// and credentials as its connector declares them (a secret is never shown back, only its last
// four); the tests that verified it and the write test that earns writes; its health, the
// re-checks and the repairs they propose; its change stream, object by object, never calling a
// polled object live; and who may use it. Each part is a tab kept in the address (?tab=).

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button, IconButton, LinkButton } from '../../components/button.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { fieldError, FormActions, TextArea, TextField } from '../../components/field.component.tsx';
import { Menu } from '../../components/menu.component.tsx';
import { Page, Panel, Properties, Section } from '../../components/page.component.tsx';
import { EmptyState, ErrorMessage, ErrorState, Loading } from '../../components/states.component.tsx';
import { TabPanel, Tabs, useTab, type TabDef } from '../../components/tabs.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useAction } from '../../hooks/action.hook.ts';
import { useToast } from '../../components/toast.component.tsx';
import { isApiError } from '../../api/client.api.ts';
import { useData, useMutation, usePermits, useQuery } from '../../data/query.data.ts';
import { useRefreshWhile } from '../../hooks/refresh.hook.ts';
import { sayReason } from './testReasons.view.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { isActive, useJobFor, useWhenDone } from '../../shell/jobs.shell.tsx';
import { Spinner } from '../../components/spinner.component.tsx';
import { Access } from './access.view.tsx';
import { Health } from './health.view.tsx';
import { Stream } from './stream.view.tsx';
import { Tests } from './tests.view.tsx';
import { NEXT, STATUS, type Connection, type Move } from './words.view.ts';
import { BeforeYouConnect } from './beforeConnect.view.tsx';
import { settingsIn, settingUp, SetupSteps, useFollowConnecting, useTestAndConnect } from './setupSteps.view.tsx';
import { useParams } from '../../hooks/params.hook.ts';
import { SetupQuestions } from './setupQuestions.view.tsx';
import { Understanding } from './understanding.view.tsx';
import { ConnectionProgress } from './progress.view.tsx';
import { SettingsForm } from './settings.view.tsx';
import { chosenWay, ChooseSignIn, needsWay, ScopesLeftOut, SetItUp, SignInRefused, wayOf } from './signInWays.view.tsx';
import { hrefWith } from '../../utils/href.util.ts';
import { typeHref } from '../../navigation/links.navigation.ts';
import { goToSignIn } from '../../utils/signInReturn.util.ts';
import { BrowserStepsTab } from './browserSteps.view.tsx';
import styles from './connect.view.module.css';

/** What a type's text was found to hold (D400). */
type TextFinding = Output<'listTextFindings'>['findings'][number];

type Setup = Output<'getConnectorSetup'>;
type TabId = 'overview' | 'setup' | 'steps' | 'tests' | 'health' | 'stream' | 'access';

const OAUTH_SIGN_IN = new Set<Setup['auth']['strategy']>(['oauth2_code', 'oauth2_code_pkce']);

const AUTH: Record<Setup['auth']['strategy'], string> = {
  none: 'No sign-in', api_key: 'API key', basic: 'User name and password', bearer: 'Bearer token', expression: 'A computed credential',
  jwt_bearer: 'Signed JWT', mtls: 'Client certificate (mutual TLS)', oauth2_client_credentials: 'OAuth client credentials', oauth2_code: 'OAuth sign-in',
  oauth2_code_pkce: 'OAuth sign-in', oauth2_refresh: 'OAuth refresh token', session_cookie: 'Session cookie', ssh_key: 'SSH key',
  username_password: 'User name and password', ws_security: 'WS-Security', x509: 'X.509 certificate',
};

/** A move on the connection, with the reason a halt needs. */
function useMove(connection: Connection) {
  const say = useToast();
  const change = useMutation('changeConnectionStatus', { invalidates: ['listConnections', 'readStream'] });
  const run = async (move: Move, reason?: string) => {
    const r = await change.run({ params: { connectionId: connection.id }, body: { move, version: connection.version, ...(reason !== undefined ? { reason } : {}) } });
    if (r.ok) say(move === 'revoke' ? 'Connection revoked: its credentials were destroyed' : `${connection.name}: ${STATUS[r.data.status].label.toLowerCase()}`);
    return r;
  };
  return { run, pending: change.pending, error: change.error, blocked: change.blocked };
}

function HaltDialog({ connection, open, onClose }: { connection: Connection; open: boolean; onClose: () => void }) {
  const move = useMove(connection);
  const [reason, setReason] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const r = await move.run('halt', reason.trim());
    if (r.ok) onClose();
  };
  return (
    <Dialog open={open} onClose={onClose} title={`Halt ${connection.name}?`} size="sm" busy={move.pending}
      description="Every read and write through it stops until someone resumes it. People who query it are told it is halted, and why.">
      <form onSubmit={submit} className={styles.form}>
        <TextArea label="Why it is halted" required rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} data-autofocus
          hint="Shown to people who query it. Say what is wrong, not any value from the system." error={fieldError(move.error, 'reason')} />
        {move.error !== undefined && fieldError(move.error, 'reason') === undefined ? <ErrorMessage error={move.error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={move.pending}>Cancel</Button>
          <Button type="submit" variant="danger" pending={move.pending} disabled={reason.trim() === ''}>Halt it</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function RevokeDialog({ connection, open, onClose }: { connection: Connection; open: boolean; onClose: () => void }) {
  const move = useMove(connection);
  return (
    <ConfirmDialog open={open} onClose={onClose} title={`Revoke ${connection.name}?`} confirmLabel="Revoke for good" tone="danger"
      typeToConfirm={connection.name} onConfirm={() => move.run('revoke')}>
      <p>Its credentials are destroyed and it serves nothing again: queries, Crons and apps that read it are told it is revoked. This cannot be undone; connect the system again to use it.</p>
    </ConfirmDialog>
  );
}

function RenameDialog({ connection, open, onClose }: { connection: Connection; open: boolean; onClose: () => void }) {
  const say = useToast();
  const rename = useMutation('renameConnection', { invalidates: ['listConnections'] });
  const [name, setName] = useState(connection.name);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const r = await rename.run({ params: { connectionId: connection.id }, body: { name: name.trim(), version: connection.version } });
    if (r.ok) {
      say('Connection renamed');
      onClose();
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Rename the connection" size="sm" busy={rename.pending}>
      <form onSubmit={submit} className={styles.form}>
        <TextField label="Name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} data-autofocus error={fieldError(rename.error, 'name')} />
        {rename.error !== undefined && fieldError(rename.error, 'name') === undefined ? <ErrorMessage error={rename.error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={rename.pending}>Cancel</Button>
          <Button type="submit" variant="primary" pending={rename.pending} disabled={name.trim() === '' || name.trim() === connection.name}>Rename</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

type Stage = Output<'getBuild'>['stages'][number];
const lastOf = (stages: Stage[], stage: Stage['stage']) => [...stages].reverse().find((s) => s.stage === stage);

/**
 * D378: a connector Silo wrote, read again while the connection stays live: what was left out before, the button, the run as
 * it goes, and how it ended (switched over, or kept its version and why).
 */
function ReadAgain({ connection, provider }: { connection: Connection; provider: string }) {
  const say = useToast();
  const { cache } = useData();
  const build = useQuery('getBuild', { params: { connectionId: connection.id } });
  const rebuild = useMutation('rebuildConnection', { invalidates: ['getBuild'] });
  const b = build.data;
  useRefreshWhile(b?.running === true, build.refetch, 2000);
  // Once it ends, what the connection reads is read again: the Overview's objects, its version, its tests.
  const was = useRef(false);
  useEffect(() => {
    if (b === undefined) return;
    if (was.current && !b.running) {
      cache.invalidate((name) => name === 'getConnection' || name === 'getConnectorSetup' || name === 'listConformanceRuns');
      const verified = lastOf(b.stages, 'verify');
      say(verified !== undefined && (verified.findings as { rebuilt?: boolean } | null)?.rebuilt === true && Date.parse(verified.completedAt ?? '') > Date.now() - 120_000
        ? `${connection.name} was read again and switched to its new version`
        : `${connection.name} kept its version: see how the reading ended`);
    }
    was.current = b.running;
  }, [b, cache, connection.name, say]);
  if (b === undefined) return null;
  const probe = lastOf(b.stages, 'probe');
  const dropped = ((probe?.findings as { dropped?: { object: string; reason: string }[] } | null)?.dropped ?? []);
  const verify = lastOf(b.stages, 'verify');
  const last = b.stages.at(-1);
  // The latest reading's ending: a failure after the last switch-over means it kept its version.
  const failedLast = !b.running && last !== undefined && last.status === 'failed';
  const rebuilt = verify !== undefined && (verify.findings as { rebuilt?: boolean } | null)?.rebuilt === true
    && !(failedLast && Date.parse(last.startedAt) > Date.parse(verify.completedAt ?? verify.startedAt));
  const kept = failedLast && !rebuilt;
  return (
    <Panel>
      <div className={styles.next}>
        <div>
          <h2 className={styles.subheading}>Read {provider} again</h2>
          <p className={styles.muted}>
            Silo builds what it reads from {provider} again, from the same documentation, with every fix since. {connection.name} stays live while the
            new version is read and tested, and switches over only if it passes.
          </p>
          {b.running ? <p>Reading {provider} again: {last?.stage === 'conform' ? 'testing the new version' : 'reading each object'}…</p> : null}
          {!b.running && dropped.length > 0 && !rebuilt ? (
            <p>Left out when it was built: {dropped.map((d) => `${d.object} (${sayReason('failed', `error:${d.reason}`).says.replace(/\.$/, '').toLowerCase()})`).join('; ')}.</p>
          ) : null}
          {!b.running && rebuilt ? (() => {
            const types = (verify!.findings as { types?: { outcome: string; proposalId: string | null } } | null)?.types;
            return (
              <p>Read again <Time value={verify!.completedAt!} />: it switched to the new version
                {types?.outcome === 'applied' ? ', and what it reads that was new is object types now.'
                  : types?.outcome === 'awaiting_review' && types.proposalId !== null
                    ? <>, and what was new is <Link href={hrefWith('/ontology/proposals/', { proposal: types.proposalId })}>drafted as object types for review</Link>.</>
                    : '.'}
              </p>
            );
          })() : null}
          {kept ? <p>The last reading did not finish ({last!.stage === 'conform' ? 'its tests did not pass' : 'see Tests'}): {connection.name} kept its version.</p> : null}
        </div>
        <Button variant={dropped.length > 0 && !rebuilt ? 'primary' : 'secondary'} icon="refresh" pending={rebuild.pending || b.running} blocked={rebuild.blocked}
          onClick={async () => {
            const r = await rebuild.run({ params: { connectionId: connection.id } });
            if (r.ok) say(`Reading ${provider} again: ${connection.name} stays live meanwhile`);
          }}>Read it again</Button>
      </div>
      {rebuild.error !== undefined ? <ErrorMessage error={rebuild.error} /> : null}
    </Panel>
  );
}

/** What a connection reads that is an object type already, by its object's name, and what is not yet. */
function useTypesOf(connectionId: string, objects: readonly string[]) {
  const ontology = useQuery('readOntology', { query: {} }, { staleMs: 60_000 });
  const typed = new Map<string, { id: string; name: string }>();
  for (const t of ontology.data?.objectTypes ?? []) {
    if (t.status === 'retired') continue;
    for (const c of t.contributingObjects) if (c.connectionId === connectionId && !typed.has(c.sourceObject)) typed.set(c.sourceObject, { id: t.id, name: t.pluralName });
  }
  return { known: ontology.data !== undefined, typed, untyped: objects.filter((o) => !typed.has(o)) };
}

/**
 * A live connection: how far Silo has got with it on its own (ENG-751: modelled and linked by C.H.A.O.S with no step of
 * the person's), then what Silo cannot tell on its own (D409) and what it understands (D411).
 */
function Live({ connection, setup }: { connection: Connection; setup: Setup | undefined }) {
  const { known, typed, untyped } = useTypesOf(connection.id, (setup?.objects ?? []).map((o) => o.name));
  const types = [...new Map([...typed.values()].map((t) => [t.id, t])).values()];
  const done = known && setup !== undefined && untyped.length === 0 && types.length > 0;
  return (
    <>
    <ConnectionProgress connection={connection} types={types} typed={known && types.length > 0} untyped={setup === undefined ? 0 : untyped.length} />
    {/* D409: with its types made, what Silo cannot tell about it on its own, asked one question at a time. */}
    {done ? <SetupQuestions connectionId={connection.id} name={connection.name} /> : null}
    {/* D411: what Silo understands of it, column by column, and how it knows. */}
    {done ? <Understanding connectionId={connection.id} name={connection.name} /> : null}
    </>
  );
}

function Overview({ connection, setup }: { connection: Connection; setup: Setup | undefined }) {
  const people = useDirectory();
  const move = useMove(connection);
  const next = NEXT[connection.status];
  return (
    <div className={styles.stack} data-grow-host="">
      {connection.status === 'halted' ? (
        <Banner tone="warn" title="Halted" urgent>
          {connection.haltedReason ?? 'It serves nothing until it is resumed.'}{connection.haltedAt !== null ? <> Since <Time value={connection.haltedAt} />.</> : null}
        </Banner>
      ) : null}
      {connection.status === 'revoked' ? (
        <Banner tone="danger" title="Revoked">Its credentials were destroyed and it serves nothing. Its history stays.</Banner>
      ) : null}
      {connection.status === 'active' && connection.notAnswering != null ? (
        // ENG-818: found within minutes by Silo's light checks; what is built on it may show figures from before.
        <Banner tone="danger" title="Not answering" urgent
          action={<LinkButton size="sm" href={`/governance/lineage/?kind=connection&ref=${connection.id}&tab=downstream` as never}>What is built on it</LinkButton>}>
          {connection.name} has not answered Silo since <Time value={connection.notAnswering.since} exact /> ({connection.notAnswering.reason}). Answers,
          apps and checks that read it may show figures from before then. Silo checks it again every few minutes and says here when it answers.
        </Banner>
      ) : null}
      {!settingUp(connection) && (connection.status === 'active' || connection.status === 'verified') && connection.trustTier === 'private' && setup !== undefined && /-draft\.\d+$/.test(setup.version)
        ? <ReadAgain connection={connection} provider={connection.provider} /> : null}
      {settingUp(connection) ? <SetupSteps connection={connection} setup={setup} /> : connection.status === 'active' ? <Live connection={connection} setup={setup} /> : next !== undefined && next.move !== 'halt' ? (
        <Panel>
          <div className={styles.next}>
            <div>
              <h2 className={styles.subheading}>What happens next</h2>
              <p className={styles.muted}>{next.hint}</p>
            </div>
            <Button variant="primary" pending={move.pending} blocked={move.blocked} onClick={() => void move.run(next.move)}>{next.label}</Button>
          </div>
          {move.error !== undefined ? <ErrorMessage error={move.error} /> : null}
        </Panel>
      ) : null}
      <Section title="About">
        <Properties items={[
          ['System', connection.provider],
          ['Connector', setup === undefined ? '—' : `${connection.trustTier === 'certified' ? 'Certified by Silo' : connection.trustTier === 'shared' ? 'Shared by another organisation' : 'Your organisation\'s'}, version ${setup.version}, ${setup.protocol.toUpperCase()}`],
          ['Status', <Badge key="s" tone={STATUS[connection.status].tone}>{STATUS[connection.status].label}</Badge>],
          ['Last healthy', connection.lastHealthyAt === null ? 'Not yet' : <Time key="h" value={connection.lastHealthyAt} />],
          ['Writes', connection.writesEnabled ? 'Enabled: governed Actions may change records here' : 'Read only'],
          ['Sign-in', setup === undefined ? '—' : needsWay(setup, connection) ? 'Not chosen yet: in Settings and credentials'
            : chosenWay(setup, connection) !== undefined ? `${chosenWay(setup, connection)!.label} (${AUTH[wayOf(setup, connection).auth.strategy]})` : AUTH[setup.auth.strategy]],
          ['Owned by', people.scopeName(connection.owningScopeId)],
          ['Created by', people.nameOf(connection.owningMembershipId)],
          connection.agentPoolId !== null ? ['Reached through', <Link key="a" href="/connect/agents/">the Silo Agent{connection.credentialCustody === 'agent' ? ', which keeps its login on the agent\'s host' : ''}</Link>] : null,
          ['Approval policy set by', connection.policyAuthority === 'owner_set' ? 'Its owner' : connection.policyAuthority === 'delegated' ? 'A named admin' : 'Super admins only'],
          ['Created', <Time key="c" value={connection.createdAt} />],
        ]} />
      </Section>
      {setup !== undefined && setup.objects.length > 0 && !settingUp(connection) ? <WhatItReads connection={connection} setup={setup} /> : null}
      {connection.status === 'active' || connection.status === 'verified' ? <TextFindings connection={connection} /> : null}
      {connection.trustTier === 'private' && connection.status === 'active' ? <ConnectorShare connection={connection} /> : null}
    </div>
  );
}

/** What it reads, each object opening the type it is, and a way to make types of those that are not yet. */
function WhatItReads({ connection, setup }: { connection: Connection; setup: Setup }) {
  const { typed, untyped } = useTypesOf(connection.id, setup.objects.map((o) => o.name));
  return (
    <Section title="What it reads" description={untyped.length === 0 ? 'What it reads from the system, and the object type each is: open one to see its records.'
      : 'What it reads from the system. Turn them into object types so people can find, query and ask about them.'}>
      <ul className={styles.chips}>{setup.objects.map((o) => {
        const t = typed.get(o.name);
        return <li key={o.name}>{t === undefined ? o.label ?? o.name : <Link href={typeHref(t.id) as never}>{o.label ?? o.name}: {t.name}</Link>}</li>;
      })}</ul>
      {untyped.length > 0 ? <p className={styles.muted}><Link href={`/ontology/derive/?connection=${connection.id}`}>Turn {untyped.length === setup.objects.length ? 'them' : `the other ${untyped.length}`} into object types</Link></p> : null}
    </Section>
  );
}

/**
 * D400: what its text holds that people total or list (receipts, invoices, bookings), found by Silo's AI from a sample,
 * and kept as a table: every record read, each reference once, kept current daily, to ask about at once.
 */
/** D406: why a connector built here is not in the catalogue, in words. */
const NOT_SHARED: Record<string, string> = {
  sharing_off: 'Sharing is off for your organisation (Settings, Sharing policy).',
  names_the_organisation: 'Its address names your organisation, so it stays your own.',
  private_address: 'It reaches a private address, so it stays your own.',
  through_an_agent: 'It reaches your own network through an agent, so it stays your own.',
  not_a_public_api: 'It describes your own database or files, not a product\'s public API, so it stays your own.',
  already_listed: 'Another connector for the same system is already in the catalogue.',
  withdrawn_here: 'Your organisation stopped sharing it.',
  not_built_here: 'It was not built here.',
  carries_a_client_id: 'A client ID or secret is written into it, so it stays your own. Keep client IDs under OAuth apps or in the connection\'s sign-in, then save a new version.',
};

/**
 * D406: a connector built here, live, in a commercial cell: whether other organisations can connect the same system with
 * it, since when, and a way to stop offering it (a super admin's); or why it stays the organisation's own.
 */
function ConnectorShare({ connection }: { connection: Connection }) {
  const read = useQuery('readConnectorShare', { params: { connectorId: connection.connectorId } }, { staleMs: 60_000 });
  const stop = useAction('withdrawConnectorShare', { said: 'It is no longer offered to other organisations; connections already made from it keep working', invalidates: ['readConnectorShare', 'browseConnectorCatalogue'] });
  const share = read.data;
  if (share === undefined || !share.available || (!share.shared && share.reason === null)) return null;
  return (
    <Section title="In the catalogue">
      {share.shared ? (
        <div className={styles.row}>
          <span className={styles.muted}>Other organisations in Silo can connect {connection.provider} with this connector{share.sharedAt === null ? '' : <>, shared <Time value={share.sharedAt} /></>}. Only how to talk to it is shared: never your sign-in, your records or your name.</span>
          <Button size="sm" variant="ghost" pending={stop.pending} blocked={stop.blocked} onClick={() => void stop.run({ params: { connectorId: connection.connectorId } })}>Stop sharing</Button>
        </div>
      ) : <span className={styles.muted}>Not shared. {NOT_SHARED[share.reason!] ?? ''}</span>}
      {stop.error !== undefined ? <ErrorMessage error={stop.error} /> : null}
    </Section>
  );
}

/**
 * What its text holds (D400): looking and keeping take time (forty texts read by Silo's AI; a pipeline, a table and its
 * first run), so each is asked for and done in the background (4 Dec 2026): the page says so while it works, and the
 * person may leave; what is found or kept is listed once it is done.
 */
function TextFindings({ connection }: { connection: Connection }) {
  const say = useToast();
  const { cache } = useData();
  const findings = useQuery('listTextFindings', { params: { connectionId: connection.id } });
  const ontology = useQuery('readOntology', { query: {} }, { staleMs: 60_000 });
  const find = useMutation('startTextFindings', { invalidates: ['listMyBackgroundJobs'] });
  const decline = useAction('declineTextFinding', { invalidates: ['listTextFindings'], said: 'Not kept: Silo will not keep it as a table unless you ask' });
  const looking = useJobFor('text_findings', 'connectionId', connection.id);
  const refresh = useCallback(() => cache.invalidate((name) => name === 'listTextFindings' || name === 'readOntology' || name === 'readVocabulary'), [cache]);
  useWhenDone(looking, refresh);
  const typeName = (id: string) => ontology.data?.objectTypes.find((t) => t.id === id)?.pluralName ?? 'records';
  const list = findings.data?.findings ?? [];
  const busy = looking !== undefined && isActive(looking);
  return (
    <Section title="What its text holds" description="Receipts, invoices, bookings and the like in its text, found by Silo's AI from a sample. Kept as a table, every record is read once, each counted once, and kept current, so questions about them are answered at once.">
      {busy ? (
        <p className={styles.row} role="status"><Spinner size={14} /><span>Silo is reading a sample of its text. You can leave this page: it carries on, and tells you when it is done.</span></p>
      ) : looking?.status === 'failed' || looking?.status === 'interrupted' ? (
        <p className={styles.muted} role="status">It could not look just now: {looking.failureMessage ?? 'something went wrong'}.</p>
      ) : null}
      {findings.data === undefined ? (findings.error !== undefined ? <ErrorMessage error={findings.error} /> : <Loading label="Reading" block={false} />) : list.length === 0 ? (
        <div className={styles.row}>
          <span className={styles.muted}>{busy ? 'Looking now.' : 'Not looked at yet.'}</span>
          <Button size="sm" icon="sparkle" pending={find.pending} blocked={find.blocked} disabled={busy}
            onClick={() => void find.run({ params: { connectionId: connection.id } }).then((r) => r.ok && say('Looking at what its text holds: Silo tells you when it is done'))}>
            Look at what its text holds
          </Button>
        </div>
      ) : (
        <ul className={styles.plainList}>
          {list.map((f) => (
            <li key={f.id} className={styles.stackTight}>
              {f.state === 'kept' ? (
                <span>Kept as <strong>{f.kinds.find((k) => k.kind === f.keptKind)?.name ?? 'a table'}</strong>, from its {typeName(f.objectTypeId).toLowerCase()}: read every day.
                  {f.pipelineId !== null ? <> <Link href={`/studio/pipelines/?pipeline=${f.pipelineId}` as never}>Its pipeline</Link></> : null}</span>
              ) : f.state === 'found' ? (
                <>
                  <FoundKinds finding={f} records={typeName(f.objectTypeId).toLowerCase()} onKept={refresh} />
                  {f.reason !== null ? <span className={styles.muted}>{f.reason}</span> : null}
                  <span><Button size="sm" variant="ghost" pending={decline.pending} onClick={() => void decline.run({ params: { findingId: f.id } })}>Not now</Button></span>
                </>
              ) : (
                <span className={styles.muted}>{typeName(f.objectTypeId)}: {f.state === 'declined' ? 'not kept' : f.reason ?? 'nothing people total or list'}.</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {[find.error, decline.error].map((e, i) => (e !== undefined ? <ErrorMessage key={i} error={e} /> : null))}
    </Section>
  );
}

/** Each kind found in a type's text, with keeping it as a table: asked for, and done in the background. */
function FoundKinds({ finding: f, records, onKept }: { finding: TextFinding; records: string; onKept: () => void }) {
  const say = useToast();
  const keep = useMutation('startKeepTextFinding', { invalidates: ['listMyBackgroundJobs'] });
  const keeping = useJobFor('text_finding_keep', 'findingId', f.id);
  useWhenDone(keeping, onKept);
  const busy = keeping !== undefined && isActive(keeping);
  return (
    <>
      {f.kinds.map((k) => (
        <span key={k.kind} className={styles.row}>
          <span><strong>{k.name}</strong>: {k.count} of the {f.sampled} {records} Silo read{k.referenced > 0 ? `, ${k.referenced} with a reference` : ''}.</span>
          <Button size="sm" variant="primary" pending={keep.pending || (busy && keeping?.subject['kind'] === k.kind)} blocked={keep.blocked} disabled={busy}
            onClick={() => void keep.run({ params: { findingId: f.id }, body: { kind: k.kind } }).then((r) => r.ok && say(`Keeping ${k.name}: Silo makes its table and tells you when it is ready`))}>
            Keep {k.name}
          </Button>
        </span>
      ))}
      {keeping?.status === 'failed' || keeping?.status === 'interrupted' ? <span className={styles.muted}>It could not be kept: {keeping.failureMessage ?? 'something went wrong'}.</span> : null}
      {keep.error !== undefined ? <ErrorMessage error={keep.error} /> : null}
    </>
  );
}

/**
 * A connection's credentials or sign-in; onSaved, where it is filled in elsewhere (D428: a list of systems tests one once its
 * keys are in). D430: where its system offers several ways to sign in, the person chooses one first, and the form is that way's.
 */
export function CredentialsForm({ connection, setup, onSaved }: { connection: Connection; setup: Setup; onSaved?: (() => void) | undefined }) {
  if (setup.authOptions === null || connection.credentialCustody === 'agent') return <WayCredentials connection={connection} setup={wayOf(setup, connection)} onSaved={onSaved} />;
  const way = chosenWay(setup, connection);
  return (
    <>
      <Section title="How it signs in">
        <ChooseSignIn connection={connection} setup={setup} />
      </Section>
      {way !== undefined ? <WayCredentials key={way.name} connection={connection} setup={wayOf(setup, connection)} onSaved={onSaved} /> : null}
    </>
  );
}

function WayCredentials({ connection, setup, onSaved }: { connection: Connection; setup: Setup; onSaved?: (() => void) | undefined }) {
  const say = useToast();
  const save = useMutation('setConnectionSecrets');
  // ENG-751: while it is being set up, credentials given (or a sign-in made) carry straight on to testing and connecting it.
  const connect = useTestAndConnect(connection);
  const [, setParams] = useParams();
  const carryOn = onSaved === undefined && settingUp(connection) && settingsIn(connection, setup);
  // ENG-783: a database still described only by its catalogue (its first version) has its tables read first, through its
  // agent and as the login just given, so it is tested and connected as the database it is, never as its catalogue.
  const tables = useMutation('readDatabaseTables', { invalidates: ['getConnection', 'listConnections', 'getConnectorSetup'] });
  const awaitingTables = setup.sourceRoute === 'database' && setup.objects.some((o) => o.name === 'catalogue_columns');
  const testAndConnect = async () => {
    if (awaitingTables) {
      const read = await tables.run({ params: { connectionId: connection.id }, body: {} });
      if (!read.ok) return;
      say(`Read ${read.data.tables} ${read.data.tables === 1 ? 'table' : 'tables'}${read.data.leftOut.length > 0 ? `; ${read.data.leftOut.length} left out` : ''}: testing it now`);
    }
    if (await connect.run()) setParams({ tab: 'overview' });
  };
  const oauth = useMutation('startOAuthFlow');
  const [values, setValues] = useState<Record<string, string>>({});
  const [sealed, setSealed] = useState<Output<'setConnectionSecrets'>['fields'] | undefined>(undefined);
  // Whether it is signed in now: what it holds, never a value (D369).
  const readiness = useQuery('getOAuthReadiness', OAUTH_SIGN_IN.has(setup.auth.strategy) ? { params: { connectionId: connection.id } } : null);
  const held = readiness.data?.credentials;
  const signedIn = held === undefined ? 'unknown' : held.fields === 0 ? 'no' : held.refreshFailures > 0 ? 'lapsed' : 'yes';
  // D376: on a system each person reads through their own account, what is shown here is yours alone.
  const own = connection.signIn === 'per_person';
  if (connection.credentialCustody === 'agent') {
    return (
      <Section title="Credentials">
        <p className={styles.muted}>Its login is kept on the Silo Agent's host; Silo holds none. Set it where the agent runs.</p>
      </Section>
    );
  }
  if (setup.auth.strategy === 'none') {
    // ENG-760: nothing to give, so the next step is testing and connecting it, offered here while it is set up.
    return (
      <Section title="Credentials">
        <div className={styles.stack}>
          <p className={styles.muted}>This system needs no sign-in.{carryOn ? ' Test it, and Silo connects it once the tests pass.' : ''}</p>
          {carryOn ? (
            <div className={styles.row}>
              <Button variant="primary" pending={connect.pending} blocked={connect.blocked} onClick={() => void testAndConnect()}>Test and connect it</Button>
            </div>
          ) : null}
          {connect.error !== undefined ? <ErrorMessage error={connect.error} /> : null}
          {tables.error !== undefined ? <ErrorMessage error={tables.error} /> : null}
        </div>
      </Section>
    );
  }
  const given = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== ''));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (Object.keys(given).length === 0) return;
    const r = await save.run({ params: { connectionId: connection.id }, body: { values: given } });
    if (r.ok) {
      setSealed(r.data.fields);
      setValues({});
      say('Credentials sealed. Silo never shows a secret again.');
      onSaved?.();
      if (carryOn) await testAndConnect();
    }
  };
  const signIn = async () => {
    const r = await oauth.run({ body: { connectionId: connection.id } });
    if (r.ok) goToSignIn(r.data.authorisationUrl);
  };
  return (
    <Section title={own ? 'Your own sign-in' : 'Credentials'} description={own
      ? `Each person reads ${connection.provider} through their own account, so what you give here is yours: nobody else reads through it. Sealed when saved; Silo never shows a secret again.`
      : `${AUTH[setup.auth.strategy]}. Sealed when saved: Silo shows only the last four characters of a secret, never the secret.`}>
      <ScopesLeftOut connection={connection} />
      {signedIn !== 'yes' ? <SetItUp connection={connection} setup={setup} /> : null}
      {signedIn !== 'yes' ? <BeforeYouConnect connectionId={connection.id} setup={setup} /> : null}
      {OAUTH_SIGN_IN.has(setup.auth.strategy) ? (
        <Panel>
          {signedIn === 'yes' ? (
            <div className={styles.next}>
              <div>
                <h3 className={styles.subheading}>{own ? `You are signed in to ${connection.provider} with your own account` : `Signed in to ${connection.provider}`}</h3>
                <p className={styles.muted}>Silo keeps the sign-in sealed and renews it itself: there is nothing to do. Sign in again only to use a different {connection.provider} account.</p>
              </div>
              <div className={styles.row}>
                {carryOn ? <Button variant="primary" icon="play" pending={connect.pending} blocked={connect.blocked} onClick={() => void testAndConnect()}>Test and connect it</Button> : null}
                <Button icon="external" pending={oauth.pending} blocked={oauth.blocked} onClick={() => void signIn()}>Sign in again</Button>
              </div>
            </div>
          ) : (
            <div className={styles.next}>
              <p className={styles.muted}>{signedIn === 'lapsed'
                ? (own ? `Renewing your sign-in failed, so Silo cannot read your ${connection.provider} account until you sign in again.`
                  : `Renewing the sign-in failed, so Silo cannot read ${connection.provider} until someone signs in again.`)
                : (own ? `You have not signed in to your own ${connection.provider} account yet, so it reads nothing for you. You are sent to ${connection.provider} to allow access, then brought back here.`
                  : `You are sent to ${connection.provider} to allow access, then brought back here. Silo keeps the sign-in sealed.`)}</p>
              <div className={styles.row}>
                <Button variant="primary" icon="external" pending={oauth.pending} blocked={oauth.blocked} onClick={() => void signIn()}>{own ? `Sign in with your ${connection.provider} account` : `Sign in to ${connection.provider}`}</Button>
                <SignInRefused connection={connection} />
              </div>
            </div>
          )}
          {oauth.error !== undefined ? <ErrorMessage error={oauth.error} /> : null}
          {connect.error !== undefined ? <ErrorMessage error={connect.error} /> : null}
        </Panel>
      ) : null}
      {setup.auth.fields.length > 0 ? (
        <form onSubmit={submit} className={styles.form} autoComplete="off">
          {setup.auth.fields.map((f) => {
            const last = sealed?.find((s) => s.name === f.name)?.lastFour;
            return (
              <TextField key={f.name} label={f.label} type={f.kind === 'secret' ? 'password' : 'text'} autoComplete={f.kind === 'secret' ? 'new-password' : 'off'}
                spellCheck={false} value={values[f.name] ?? ''} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
                hint={last != null ? `Sealed; ends ${last}` : f.kind === 'secret' ? (own ? 'Your own: nobody else reads through it. Leave empty to keep what is sealed.' : 'Leave empty to keep what is sealed.') : undefined}
                error={fieldError(save.error, `values.${f.name}`)} />
            );
          })}
          {save.error !== undefined ? <ErrorMessage error={save.error} /> : null}
          {connect.error !== undefined ? <ErrorMessage error={connect.error} /> : null}
          <FormActions>
            <Button type="submit" {...(carryOn ? { variant: 'primary' as const } : {})} pending={save.pending || connect.pending} blocked={save.blocked} disabled={Object.keys(given).length === 0}>{carryOn ? (awaitingTables ? 'Save, read its tables and connect' : 'Save and connect') : 'Save credentials'}</Button>
          </FormActions>
        </form>
      ) : null}
    </Section>
  );
}

export function ConnectionPage({ connectionId }: { connectionId: string }) {
  // Read afresh whenever its page opens (ENG-751): Silo may have tested, confirmed or activated it in the background since,
  // and a change sent with the version held before would be refused.
  const read = useQuery('getConnection', { params: { connectionId } }, { staleMs: 0 });
  const connection = read.data;
  // ENG-751: Silo testing and connecting it in the background: kept fresh on every tab.
  useFollowConnecting(connection, read.refetch);
  const setup = useQuery('getConnectorSetup', connection === undefined ? null : { params: { connectorId: connection.connectorId }, query: { manifestId: connection.manifestId } }, { staleMs: 10 * 60_000 });
  const permits = usePermits();
  const waiting = useQuery('listHealProposals', { query: { connectionId, disposition: 'awaiting_review' } }, { staleMs: 60_000 });
  const [renaming, setRenaming] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [halting, setHalting] = useState(false);
  const router = useRouter();
  usePageContext({ scope: { kind: 'page', page: 'connect' }, scopeLabel: connection?.name ?? 'a connection' });

  const revoked = connection?.status === 'revoked';
  const tabs: readonly TabDef<TabId>[] = [
    { id: 'overview', label: 'Overview' },
    { id: 'setup', label: 'Settings and credentials', disabled: revoked ? 'A revoked connection keeps no settings or credentials' : undefined },
    // D327: a browser connection's recorded steps.
    ...(setup.data?.browser != null ? [{ id: 'steps' as const, label: 'Steps' }] : []),
    { id: 'tests', label: 'Tests and writes' },
    { id: 'health', label: 'Health', count: waiting.data !== undefined && waiting.data.proposals.length > 0 ? waiting.data.proposals.length : undefined },
    { id: 'stream', label: 'Change stream', disabled: permits('readStream')?.message },
    { id: 'access', label: 'Access' },
  ];
  const [tab, setTab] = useTab(tabs);

  if (connection === undefined) {
    if (read.status === 'error') {
      return (
        <Page title="Connection" crumbs={[{ label: 'Connections' }, { label: 'Connections', href: '/connect/connections/' }]}>
          {isApiError(read.error) && read.error.status === 404
            ? <EmptyState icon="plug" title="No such connection" action={<Link href="/connect/connections/">Back to Connections</Link>}>It may have been removed, or you may not see it.</EmptyState>
            : <ErrorState error={read.error} what="The connection" onRetry={read.refetch} />}
        </Page>
      );
    }
    return <Loading label="Reading the connection" />;
  }

  return (
    <Page title={connection.name} crumbs={[{ label: 'Connections' }, { label: 'Connections', href: '/connect/connections/' }]}
      meta={<span className={styles.row}>
        <Badge tone={STATUS[connection.status].tone}>{STATUS[connection.status].label}</Badge>
        <span>{connection.provider}</span>
        {connection.writesEnabled ? <Badge tone="accent">Writes enabled</Badge> : null}
      </span>}
      actions={revoked ? undefined : (
        <Menu label="More for this connection" items={[
          { label: 'Rename', icon: 'edit', onSelect: () => setRenaming(true), blocked: permits('renameConnection') },
          ...(connection.trustTier === 'private' ? [{ label: 'Edit its connector (for developers)', icon: 'edit' as const, description: 'Fix how it reads the system, in code',
            onSelect: () => router.push(hrefWith('/connect/builder/', { edit: connection.connectorId, connection: connection.id }) as never) }] : []),
          ...(connection.status === 'active' ? [{ label: 'Halt…', icon: 'pause' as const, description: 'Stop every read and write until it is resumed', onSelect: () => setHalting(true), blocked: permits('changeConnectionStatus') }] : []),
          { separator: true },
          { label: 'Revoke…', icon: 'trash', tone: 'danger', onSelect: () => setRevoking(true), blocked: permits('changeConnectionStatus') },
        ]} renderTrigger={(p) => <IconButton {...p} label="More for this connection" icon="more" />} />
      )}>
      <Tabs label="Connection" tabs={tabs} current={tab} onChange={setTab} />
      <TabPanel id={tab}>
        {tab === 'overview' ? <Overview connection={connection} setup={setup.data} /> : null}
        {tab === 'setup' ? (setup.data === undefined
          ? (setup.status === 'error' ? <ErrorMessage error={setup.error} onRetry={setup.refetch} /> : <Loading label="Reading its connector" />)
          : (
            <div className={styles.stack} data-grow-host="">
              <SettingsForm key={`s${connection.version}`} connection={connection} setup={setup.data} />
              <CredentialsForm connection={connection} setup={setup.data} />
            </div>
          )) : null}
        {tab === 'steps' && setup.data?.browser != null ? (
          <BrowserStepsTab steps={setup.data.browser} connectorId={connection.connectorId} ownConnector={connection.trustTier === 'private'} />
        ) : null}
        {tab === 'tests' ? <Tests connection={connection} setup={setup.data} /> : null}
        {tab === 'health' ? <Health connection={connection} /> : null}
        {tab === 'stream' ? <Stream connection={connection} /> : null}
        {tab === 'access' ? <Access connection={connection} /> : null}
      </TabPanel>
      {renaming ? <RenameDialog connection={connection} open onClose={() => setRenaming(false)} /> : null}
      <HaltDialog connection={connection} open={halting} onClose={() => setHalting(false)} />
      <RevokeDialog connection={connection} open={revoking} onClose={() => setRevoking(false)} />
    </Page>
  );
}
