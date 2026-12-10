'use client';

// D430: a system offering several ways to sign in (an app signed in to, a token pasted, a service account). The person
// connecting chooses one for each connection; nothing is chosen for them. Each way says what it takes; once one is
// chosen, the connection's form, its steps outside Silo and its sign-in are that way's (wayOf), and another may be
// chosen later, which removes what was given for the one before.

import { useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Button } from '../../components/button.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { FormActions, TextArea } from '../../components/field.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation } from '../../data/query.data.ts';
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

/** The setup form as the connection signs in: the way it chose, in place of the first. */
export function wayOf(setup: Setup, connection: Pick<Connection, 'authOption'>): Setup {
  const way = chosenWay(setup, connection);
  return way === undefined ? setup : { ...setup, auth: way.auth, signIn: way.signIn, guide: way.guide };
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
  const pick = async (way: Way) => {
    const r = await choose.run({ params: { connectionId: connection.id }, body: { authOption: way.name, version: connection.version } });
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
  const [open, setOpen] = useState(false);
  const [said, setSaid] = useState('');
  const [answer, setAnswer] = useState<string | undefined>(undefined);
  const send = async () => {
    const r = await report.run({ params: { connectionId: connection.id }, body: { said } });
    if (!r.ok) return;
    if (r.data.outcome === 'repairing') {
      say(`Silo is correcting how ${connection.name} signs in. It tells you when to sign in again.`);
      setOpen(false);
      setSaid('');
    } else {
      setAnswer(r.data.fix ?? undefined);
    }
  };
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => { setAnswer(undefined); setOpen(true); }}>{connection.provider} showed an error instead?</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={`What did ${connection.provider} say?`}
        description={`Copy the message ${connection.provider} showed when it refused, and Silo works out what to change: its own connector, or something at ${connection.provider}.`}>
        <TextArea label="What it said" rows={4} value={said} onChange={(e) => setSaid(e.target.value)} hint="Leave out anything private: Silo needs only the message." />
        {answer !== undefined ? <p className={styles.muted} role="status">{answer}</p> : null}
        {report.error !== undefined ? <ErrorMessage error={report.error} /> : null}
        <FormActions>
          <Button variant="primary" pending={report.pending} blocked={report.blocked} disabled={said.trim() === ''} onClick={() => void send()}>Work out what to change</Button>
        </FormActions>
      </Dialog>
    </>
  );
}

