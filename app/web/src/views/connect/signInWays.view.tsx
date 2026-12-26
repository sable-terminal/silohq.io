'use client';

// D430: a system offering several ways to sign in (an app signed in to, a token pasted, a service account). The person
// connecting chooses one for each connection; nothing is chosen for them. Each way says what it takes; once one is
// chosen, the connection's form, its steps outside Silo and its sign-in are that way's (wayOf), and another may be
// chosen later, which removes what was given for the one before.

import { useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Button } from '../../components/button.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { FormActions, TextArea, TextField } from '../../components/field.component.tsx';
import { CopyButton } from '../../components/copy.component.tsx';
import { Panel } from '../../components/page.component.tsx';
import { isActive, useJobFor } from '../../shell/jobs.shell.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useData, useMutation, useQuery } from '../../data/query.data.ts';
import type { Connection } from './words.view.ts';
import styles from './connect.view.module.css';

type Setup = Output<'getConnectorSetup'>;
type Way = NonNullable<Setup['authOptions']>[number];

const SIGNS_IN = new Set<Setup['auth']['strategy']>(['oauth2_code', 'oauth2_code_pkce']);

/** The way a connection chose, where its system offers several and it has chosen one it still offers. */
export function chosenWay(setup: Setup, connection: Pick<Connection, 'authOption'>): Way | undefined {
  return connection.authOption === null ? undefined : setup.authOptions?.find((w) => w.name === connection.authOption);
}

/** Whether the person must still choose how the connection signs in. */
export function needsWay(setup: Setup, connection: Pick<Connection, 'authOption'>): boolean {
  return setup.authOptions !== null && chosenWay(setup, connection) === undefined;
}

/**
 * The setup form as the connection signs in: the way it chose, in place of the first; (D440) asking for the write scopes
 * too where it is allowed to write; and (D434) asking for none of the scopes it connects without.
 */
export function wayOf(setup: Setup, connection: Pick<Connection, 'authOption' | 'scopesLeftOut' | 'writeAccess'>): Setup {
  const way = chosenWay(setup, connection);
  const chosen = way === undefined ? setup
    : { ...setup, auth: way.auth, signIn: way.signIn, scopes: way.scopes, writeScopes: way.writeScopes, guide: way.guide, setUp: way.setUp, cannotSetUp: way.cannotSetUp };
  const also = (scopes: readonly string[]) => [...scopes, ...chosen.writeScopes.filter((s) => !scopes.includes(s))];
  const as = !connection.writeAccess || chosen.writeScopes.length === 0 ? chosen
    : { ...chosen, scopes: also(chosen.scopes), signIn: chosen.signIn === null ? null : { ...chosen.signIn, scopes: also(chosen.signIn.scopes) } };
  const out = new Set(connection.scopesLeftOut);
  if (out.size === 0) return as;
  const kept = (scopes: readonly string[]) => scopes.filter((s) => !out.has(s));
  return { ...as, scopes: kept(as.scopes), signIn: as.signIn === null ? null : { ...as.signIn, scopes: kept(as.signIn.scopes) } };
}

/** What a way asks of the person, in a line. */
function asks(way: Way, provider: string): string {
  if (way.auth.strategy === 'none') return 'Nothing to give.';
  if (SIGNS_IN.has(way.auth.strategy)) return `You sign in at ${provider}${way.guide !== null ? ', after the steps it shows' : ''}.`;
  const fields = way.auth.fields.map((f) => f.label);
  return fields.length === 0 ? 'You give Silo what it asks for.' : `You give Silo: ${fields.join(', ')}.`;
}

/** The ways the system offers, side by side, none chosen; choosing one makes the rest of the form that way's. */
export function ChooseSignIn({ connection, setup, onChosen }: { connection: Connection; setup: Setup; onChosen?: (() => void) | undefined }) {
  const say = useToast();
  const choose = useMutation('setConnectionAuthOption', { invalidates: ['getOAuthReadiness', 'listConnections'] });
  const current = chosenWay(setup, connection);
  const [changing, setChanging] = useState(false);
  const [confirm, setConfirm] = useState<Way | undefined>(undefined);
  const ways = setup.authOptions ?? [];
  const { api } = useData();
  const pick = async (way: Way) => {
    // ENG-751: Silo may have moved the connection on since the page read it (testing and connecting it in the background):
    // the way the person confirmed is sent against the connection as it is now, not refused for Silo's own steps.
    const now = connection.status === 'draft' || connection.status === 'probing' || connection.status === 'verified'
      ? await api.call('getConnection', { params: { connectionId: connection.id } }).then((c) => c.version, () => connection.version) : connection.version;
    const r = await choose.run({ params: { connectionId: connection.id }, body: { authOption: way.name, version: now } });
    if (r.ok) {
      say(`${connection.name} signs in this way now: ${way.label}`);
      setChanging(false);
      onChosen?.();
    }
    return r;
  };

  if (current !== undefined && !changing) {
    return (
      <div className={styles.next}>
        <p className={styles.muted}>Signs in this way: <strong>{current.label}</strong>. {current.about}</p>
        <Button onClick={() => setChanging(true)}>Choose another way</Button>
      </div>
    );
  }
  return (
    <>
      <div>
        <h3 className={styles.subheading}>How should Silo sign in to {connection.provider}?</h3>
        <p className={styles.muted}>
          {connection.provider} offers {ways.length === 2 ? 'two ways' : `${ways.length} ways`}. Choose the one that suits you; you can change it later.
          {current !== undefined ? ' Choosing another way removes what was given for this one.' : ''}
        </p>
        <ul className={styles.ways} aria-label={`Ways to sign in to ${connection.provider}`}>
          {ways.map((way) => (
            <li key={way.name} className={styles.way}>
              <div>
                <h4 className={styles.wayLabel}>{way.label}</h4>
                <p className={styles.muted}>{way.about}</p>
                <p className={styles.muted}>{asks(way, connection.provider)}</p>
              </div>
              <Button variant={current?.name === way.name ? 'secondary' : 'primary'} pending={choose.pending} blocked={choose.blocked} disabled={current?.name === way.name}
                onClick={() => (current !== undefined ? setConfirm(way) : void pick(way))}>
                {current?.name === way.name ? 'In use' : 'Use this way'}
              </Button>
            </li>
          ))}
        </ul>
        {current !== undefined ? <Button onClick={() => setChanging(false)}>Keep {current.label}</Button> : null}
        {choose.error !== undefined ? <ErrorMessage error={choose.error} /> : null}
      </div>
      <ConfirmDialog open={confirm !== undefined} onClose={() => setConfirm(undefined)} title={`Sign in by "${confirm?.label ?? ''}" instead?`}
        confirmLabel="Change how it signs in" tone="danger" onConfirm={() => pick(confirm!)}>
        <p>What was given for &ldquo;{current?.label}&rdquo; (its keys or sign-in) is removed, and {connection.name} reads nothing until it is given what the new way needs.</p>
      </ConfirmDialog>
    </>
  );
}

/**
 * D431: a provider whose sign-in page refused and never sent the person back to Silo (a scope it no longer has, say): the
 * person says what the page showed, and Silo reads whose it is to put right. The connector's, where Silo wrote it, Silo
 * corrects and says when to sign in again; the person's is said back to them with what to change.
 */
export function SignInRefused({ connection }: { connection: Connection }) {
  const say = useToast();
  const report = useMutation('reportSignInRefusal', { invalidates: ['getBuild', 'listMyBackgroundJobs'] });
  const leaveOut = useMutation('setConnectionScopesLeftOut', { invalidates: LEFT_OUT_READS });
  const [open, setOpen] = useState(false);
  const [said, setSaid] = useState('');
  const [answer, setAnswer] = useState<string | undefined>(undefined);
  const [withheld, setWithheld] = useState<string[]>([]);
  const send = async () => {
    const r = await report.run({ params: { connectionId: connection.id }, body: { said } });
    if (!r.ok) return;
    if (r.data.outcome === 'repairing') {
      say(`Silo is correcting how ${connection.name} signs in. It tells you when to sign in again.`);
      setOpen(false);
      setSaid('');
    } else {
      setAnswer(r.data.fix ?? undefined);
      setWithheld(r.data.withheld);
    }
  };
  // D434: a scope the provider withholds, named: signing in without it, the records that need it left out.
  const without = async () => {
    const r = await leaveOut.run({ params: { connectionId: connection.id }, body: { scopes: [...connection.scopesLeftOut, ...withheld], version: connection.version } });
    if (!r.ok) return;
    say(`Silo no longer asks ${connection.provider} for ${withheld.join(', ')}. Sign in again.`);
    setOpen(false);
    setSaid('');
    setWithheld([]);
  };
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => { setAnswer(undefined); setWithheld([]); setOpen(true); }}>{connection.provider} showed an error instead?</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={`What did ${connection.provider} say?`}
        description={`Copy the message ${connection.provider} showed when it refused, and Silo works out what to change: its own connector, or something at ${connection.provider}.`}>
        <TextArea label="What it said" rows={4} value={said} onChange={(e) => setSaid(e.target.value)} hint="Leave out anything private: Silo needs only the message." />
        {answer !== undefined ? <p className={styles.muted} role="status">{answer}</p> : null}
        {report.error !== undefined ? <ErrorMessage error={report.error} /> : null}
        {leaveOut.error !== undefined ? <ErrorMessage error={leaveOut.error} /> : null}
        <FormActions>
          {withheld.length > 0 ? (
            <Button variant="primary" pending={leaveOut.pending} blocked={leaveOut.blocked} onClick={() => void without()}>Sign in without {withheld.join(', ')}</Button>
          ) : null}
          <Button variant={withheld.length > 0 ? 'secondary' : 'primary'} pending={report.pending} blocked={report.blocked} disabled={said.trim() === ''} onClick={() => void send()}>Work out what to change</Button>
        </FormActions>
      </Dialog>
    </>
  );
}

/**
 * D433, "Set it up for me": where the connector says how, Silo makes what this way needs at the provider with the
 * provider's own tool, in a throwaway space it deletes after; the person gives the tool only what lets it act for them.
 * Shown only where this Silo runs such tools (never on an air-gapped install). What the tool cannot give back is asked
 * last, saying where it is.
 */
export function SetItUp({ connection, setup }: { connection: Connection; setup: Setup }) {
  const say = useToast();
  const where = useQuery('getSetupEnvironment', {}, { staleMs: 10 * 60_000 });
  const start = useMutation('provisionConnection', { invalidates: ['listMyBackgroundJobs'] });
  const leaveOut = useMutation('setConnectionScopesLeftOut', { invalidates: LEFT_OUT_READS });
  const job = useJobFor('connector_sign_in_setup', 'connectionId', connection.id);
  const [values, setValues] = useState<Record<string, string>>({});
  const offer = setup.setUp;
  if (where.data?.available !== true) return null;
  if (offer === null) {
    // A way Silo cannot set up, where it can another or read the tool's pages for this one, says why.
    return setup.cannotSetUp === null ? null : (
      <p className={styles.muted}>Silo cannot set this way up for you with {connection.provider}&rsquo;s own tool. {setup.cannotSetUp}{setup.guide !== null ? ' Follow the steps below instead.' : ''}</p>
    );
  }
  const working = job !== undefined && isActive(job);
  const result = (job?.status === 'succeeded' ? job.result : undefined) as Record<string, unknown> | undefined | null;
  const text = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined);
  const asked = (() => {
    try {
      return JSON.parse(text(result?.['ask']) ?? '[]') as { into: string; field: string | null; where: string }[];
    } catch {
      return [];
    }
  })();
  // D434: scopes the provider said it withholds until it allows them, which the connection does not do without yet.
  const withheld = result?.['outcome'] === 'failed' ? (text(result['withheld']) ?? '').split(' ').filter((s) => s !== '' && !connection.scopesLeftOut.includes(s)) : [];
  const run = async (without: string[]) => {
    if (without.length > 0) {
      const l = await leaveOut.run({ params: { connectionId: connection.id }, body: { scopes: [...connection.scopesLeftOut, ...without], version: connection.version } });
      if (!l.ok) return;
    }
    const r = await start.run({ params: { connectionId: connection.id }, body: { values } });
    if (r.ok) {
      setValues({});
      say(`Silo is setting it up at ${connection.provider}${without.length > 0 ? ` without ${without.join(', ')}` : ''}. You can leave this page: you are told when it is done.`);
    }
  };
  const ready = offer.signIn.every((f) => (values[f.name] ?? '').trim() !== '');
  return (
    <Panel>
      <h3 className={styles.subheading}>Let Silo set it up at {connection.provider}</h3>
      <p className={styles.muted}>
        Silo runs {connection.provider}&rsquo;s own tool ({offer.tool}) for you in a space made for this and deleted after, makes what this way
        needs, and keeps it sealed. {offer.signIn.length > 0 ? 'The tool needs this to act for you; Silo uses it once and never keeps it.' : ''}
      </p>
      {working ? <p className={styles.muted} role="status">Setting it up at {connection.provider}&hellip;</p> : null}
      {result !== undefined && result !== null && result['outcome'] === 'made' ? (
        <div className={styles.stack} role="status">
          <p>{text(result['made']) !== undefined ? `Made at ${connection.provider}: ${text(result['made'])}.` : `Set up at ${connection.provider}.`}{asked.length > 0 ? ' Still needed from you:' : ''}</p>
          {text(result['clientId']) !== undefined ? (
            <div className={styles.secret}>
              <span className={styles.secretLabel}>Its client ID</span>
              <code className={styles.mono}>{text(result['clientId'])}</code>
              <CopyButton value={text(result['clientId'])!} label="Copy the client ID" />
            </div>
          ) : null}
          {asked.length > 0 ? (
            <ul className={styles.plainList} aria-label="Still needed from you">
              {asked.map((a, i) => <li key={i}><strong>{a.into === 'client_secret' ? 'The app\'s client secret' : a.into === 'client_id' ? 'The app\'s client ID' : setup.auth.fields.find((f) => f.name === a.field)?.label ?? a.field}</strong>: {a.where}</li>)}
            </ul>
          ) : null}
        </div>
      ) : null}
      {result !== undefined && result !== null && result['outcome'] === 'failed' ? (
        <p className={styles.muted} role="alert">{text(result['said']) !== undefined ? <>{connection.provider} said: &ldquo;{text(result['said'])}&rdquo;. </> : null}{text(result['fix'])}</p>
      ) : null}
      {job?.status === 'failed' || job?.status === 'interrupted' ? <p className={styles.muted} role="alert">It stopped before it finished: {job.failureMessage ?? 'try again'}.</p> : null}
      {!working ? (
        <div className={styles.form}>
          {offer.signIn.map((f) => (
            <TextField key={f.name} label={f.label} type="password" autoComplete="new-password" spellCheck={false} value={values[f.name] ?? ''}
              onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} hint={f.hint ?? undefined} />
          ))}
          {withheld.length > 0 ? (
            <p className={styles.muted}>To set it up without {withheld.length === 1 ? 'it' : 'them'}, give the tool what it needs again: Silo never keeps it.</p>
          ) : null}
          {leaveOut.error !== undefined ? <ErrorMessage error={leaveOut.error} /> : null}
          {start.error !== undefined ? <ErrorMessage error={start.error} /> : null}
          <FormActions>
            {withheld.length > 0 ? (
              <Button variant="primary" pending={leaveOut.pending || start.pending} blocked={leaveOut.blocked || start.blocked} disabled={!ready} onClick={() => void run(withheld)}>Set it up without {withheld.join(', ')}</Button>
            ) : null}
            <Button variant={withheld.length > 0 ? 'secondary' : 'primary'} pending={withheld.length === 0 && start.pending} blocked={start.blocked} disabled={!ready} onClick={() => void run([])}>{withheld.length > 0 ? 'Try again' : 'Set it up for me'}</Button>
          </FormActions>
        </div>
      ) : null}
    </Panel>
  );
}

// What changes when the scopes a connection connects without change: the connection, and the form drawn from it.
const LEFT_OUT_READS = ['getConnection', 'listConnections', 'getOAuthReadiness'] as const;

/**
 * D434: the scopes this connection connects without, which its provider withholds from its app until it allows them, as
 * its person chose: never asked for, and the records that need them left out. Asked for again once the provider allows.
 */
export function ScopesLeftOut({ connection }: { connection: Connection }) {
  const say = useToast();
  const change = useMutation('setConnectionScopesLeftOut', { invalidates: LEFT_OUT_READS });
  const scopes = connection.scopesLeftOut;
  if (scopes.length === 0) return null;
  const them = scopes.length === 1 ? 'it' : 'them';
  const again = async () => {
    const r = await change.run({ params: { connectionId: connection.id }, body: { scopes: [], version: connection.version } });
    if (r.ok) say(`Silo asks ${connection.provider} for ${scopes.join(', ')} again from the next time it signs in or is set up.`);
  };
  return (
    <Panel>
      <h3 className={styles.subheading}>Connected without {scopes.join(', ')}</h3>
      <p className={styles.muted}>
        {connection.provider} said it does not let this app have {scopes.length === 1 ? 'this scope' : 'these scopes'} until it allows {them}, so, as you chose,
        Silo does not ask for {them} and leaves out the records that need {them}. Once {connection.provider} allows {them}, ask for {them} again, sign in or set it
        up again, then press Read it again on the connection&rsquo;s Overview.
      </p>
      {change.error !== undefined ? <ErrorMessage error={change.error} /> : null}
      <FormActions>
        <Button pending={change.pending} blocked={change.blocked} onClick={() => void again()}>Ask for {them} again</Button>
      </FormActions>
    </Panel>
  );
}
