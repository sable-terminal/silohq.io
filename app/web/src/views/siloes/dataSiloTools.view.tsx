'use client';

// Your own tools in the Data Silo (ENG-693; Tommy, 22 December 2026, D-19 2A). Power BI, Tableau, Excel, a notebook or
// the mysql client connect through Silo, as any tool that connects to MySQL does, signed in with a user name and
// password you make here:
// - Where they connect, and that TLS must be on.
// - Make a sign-in for a tool: a name you know it by, and how long it signs in for. Its password is shown once, with
//   what to put in the tool; Silo keeps only a hash of it.
// - Your sign-ins: when each was last used and when it ends; revoking one stops tools using it at their next statement.
// What a tool reads and changes is what you may, as on this page; its statements are listed with yours.

import { Fragment, useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { CopyButton } from '../../components/copy.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { FormActions, Segmented, TextField } from '../../components/field.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import styles from './siloes.view.module.css';

type Credential = Output<'listDataSiloToolCredentials'>['credentials'][number];
type Days = '30' | '90' | '365';

const STATE: Record<Credential['status'], { label: string; tone: 'ok' | 'neutral' | 'warn' }> = {
  active: { label: 'Signs in', tone: 'ok' }, expired: { label: 'Ended', tone: 'warn' }, revoked: { label: 'Revoked', tone: 'neutral' },
};

const hostAndPort = (address: string): { host: string; port: string } => {
  const at = address.lastIndexOf(':');
  return at === -1 ? { host: address, port: '3306' } : { host: address.slice(0, at), port: address.slice(at + 1) };
};

interface Setting { label: string; value: string; mono: boolean; copy?: string | undefined }

/** What to put in a tool, for an address; with the sign-in's user name and password once it is made. */
function Settings({ address, username, password }: { address: string; username?: string | undefined; password?: string | undefined }) {
  const { host, port } = hostAndPort(address);
  const user = username ?? '<your user name>';
  const jdbc = `jdbc:mysql://${host}:${port}/?sslMode=REQUIRED`;
  const cli = `mysql -h ${host} -P ${port} -u ${user} -p --ssl-mode=REQUIRED`;
  const rows: Setting[] = [
    ...(username === undefined ? [] : [{ label: 'User name', value: username, mono: true, copy: 'Copy the user name' }]),
    ...(password === undefined ? [] : [{ label: 'Password', value: password, mono: true, copy: 'Copy the password' }]),
    { label: 'Server', value: host, mono: true, copy: 'Copy the server' },
    { label: 'Port', value: port, mono: true },
    { label: 'Connection type', value: 'MySQL, with SSL/TLS required', mono: false },
    { label: 'JDBC address', value: jdbc, mono: true, copy: 'Copy the JDBC address' },
    { label: 'mysql client', value: cli, mono: true, copy: 'Copy the command' },
  ];
  return (
    <dl className={styles.settings}>
      {rows.map((r) => (
        <Fragment key={r.label}>
          <dt>{r.label}</dt>
          <dd className={r.mono ? styles.mono : undefined}>{r.value}</dd>
          <span>{r.copy === undefined ? null : <CopyButton value={r.value} label={r.copy} />}</span>
        </Fragment>
      ))}
    </dl>
  );
}

function MakeDialog({ onClose }: { onClose: () => void }) {
  const say = useToast();
  const make = useMutation('createDataSiloToolCredential', { invalidates: ['listDataSiloToolCredentials'] });
  const [label, setLabel] = useState('');
  const [days, setDays] = useState<Days>('90');
  const [made, setMade] = useState<Output<'createDataSiloToolCredential'> | undefined>(undefined);

  const go = async () => {
    const r = await make.run({ body: { label: label.trim(), days: Number(days) as 30 | 90 | 365 } });
    if (r.ok) {
      setMade(r.data);
      say('Sign-in made');
    }
  };

  if (made !== undefined) {
    return (
      <Dialog open onClose={onClose} title={`${made.credential.label} can sign in`} size="lg">
        <div className={styles.stack}>
          <Banner tone="ok" title="Copy the password now: Silo shows it only once">
            <p>Put these in your tool. It signs in until <Time value={made.credential.expiresAt} />, or until you revoke it.</p>
          </Banner>
          <Settings address={made.address} username={made.credential.username} password={made.password} />
          <p className={styles.muted}>Turn on SSL or TLS in the tool: Silo refuses a connection without it. If the tool asks about prepared statements, leave them to the tool (useServerPrepStmts=false, the usual setting).</p>
          <FormActions><Button variant="primary" onClick={onClose}>Done</Button></FormActions>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog open onClose={onClose} title="Make a sign-in for a tool" busy={make.pending}
      description="Your tool signs in with a user name and password made for it. It reads and changes only what you may, as on this page.">
      <div className={styles.stack}>
        <TextField label="What it is for" value={label} onChange={(e) => setLabel(e.target.value)} hint="For example Power BI on my laptop. Only you see it." />
        <Segmented name="days" label="Signs in for" value={days} onChange={setDays}
          options={[{ value: '30', label: '30 days' }, { value: '90', label: '90 days' }, { value: '365', label: 'A year' }]} />
        {make.error !== undefined ? <ErrorMessage error={make.error} /> : null}
        <FormActions>
          <Button variant="primary" pending={make.pending} blocked={make.blocked} disabled={label.trim() === ''} onClick={() => void go()}>Make the sign-in</Button>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
        </FormActions>
      </div>
    </Dialog>
  );
}

/** Your own tools: where they connect, your sign-ins for them, and revoking one. */
export function Tools({ address }: { address: string | null }) {
  const list = useQuery('listDataSiloToolCredentials', {});
  const revoke = useMutation('revokeDataSiloToolCredential', { invalidates: ['listDataSiloToolCredentials'] });
  const [making, setMaking] = useState(false);
  const [ending, setEnding] = useState<Credential | undefined>(undefined);
  if (address === null) {
    return (
      <Section title="Your own tools" description="Power BI, Tableau, Excel, notebooks and other tools that connect to MySQL.">
        <EmptyNote>Connecting your own tools is not set up in this Silo. Ask whoever runs it.</EmptyNote>
      </Section>
    );
  }
  return (
    <Section title="Your own tools" description="Power BI, Tableau, Excel, a notebook or any tool that connects to MySQL can read the Data Silo as you, through Silo. What it reads and changes is what you may, and its statements are listed with yours."
      actions={<Button variant="primary" onClick={() => setMaking(true)}>Make a sign-in for a tool</Button>}>
      <Settings address={address} />
      <QueryView query={list} what="your sign-ins for tools" isEmpty={(d) => d.credentials.length === 0}
        empty={<EmptyNote>No sign-ins yet. Make one for each tool, so you can revoke one without the others.</EmptyNote>}>
        {(d) => (
          <DataTable label="Your sign-ins for tools" dense rows={d.credentials} rowKey={(c) => c.id} columns={[
            { id: 'label', header: 'For', primary: true, cell: (c) => c.label },
            { id: 'user', header: 'User name', cell: (c) => <span className={styles.rowEnd}><span className={styles.mono}>{c.username}</span><CopyButton value={c.username} label="Copy" /></span> },
            { id: 'state', header: 'State', cell: (c) => <Badge tone={STATE[c.status].tone}>{STATE[c.status].label}</Badge> },
            { id: 'used', header: 'Last used', width: 'sm', cell: (c) => (c.lastUsedAt === null ? <span className={styles.muted}>Never</span> : <Time value={c.lastUsedAt} />) },
            { id: 'ends', header: 'Ends', width: 'sm', cell: (c) => <Time value={c.revokedAt ?? c.expiresAt} /> },
            { id: 'act', header: <span className="visually-hidden">Act</span>, align: 'end', cell: (c) => (
              c.status === 'active' ? <Button size="sm" variant="ghost" onClick={() => setEnding(c)}>Revoke</Button> : null
            ) },
          ]} />
        )}
      </QueryView>
      {making ? <MakeDialog onClose={() => setMaking(false)} /> : null}
      <ConfirmDialog open={ending !== undefined} onClose={() => setEnding(undefined)} title={`Revoke ${ending?.label ?? ''}?`} confirmLabel="Revoke it" tone="danger" done="Revoked"
        onConfirm={() => revoke.run({ params: { credentialId: ending!.id } })}>
        <p>Tools using it stop at their next statement, and it cannot sign in again. Make a new one if you need it.</p>
      </ConfirmDialog>
    </Section>
  );
}
