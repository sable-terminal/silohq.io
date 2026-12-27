'use client';

// Connecting a database (ENG-768, from the new-engineer walk): the engine, where it is, and the Silo Agent that reaches
// it. Silo reaches a database inside the organisation's network only through a Silo Agent, a small program on a machine
// that can reach it: it connects out to Silo, so nothing connects in. The login is given next, on the connection's
// page, and kept by Silo; then Silo reads the database's own tables, columns and keys, and makes its connector from them.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { fieldError, FormActions, SelectField, TextField } from '../../components/field.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { useOwningScope } from './owningScope.view.tsx';
import styles from './connect.view.module.css';

/** The databases a Silo Agent connects (the SQL engine on the server decides; these are the ones it accepts). */
type Engine = 'postgres' | 'mysql' | 'sqlserver' | 'oracle';

/** Each engine's name, its usual port, and a read-only login a database administrator can make for Silo. */
export const ENGINES: Record<Engine, { label: string; port: number; login: string }> = {
  postgres: { label: 'PostgreSQL', port: 5432,
    // ENG-783: PostgreSQL shows a login a table's keys only where it holds more than SELECT on it; REFERENCES shows them and
    // changes nothing.
    login: 'CREATE ROLE silo_reader LOGIN PASSWORD \'…\';\nGRANT USAGE ON SCHEMA public TO silo_reader;\nGRANT SELECT, REFERENCES ON ALL TABLES IN SCHEMA public TO silo_reader;' },
  mysql: { label: 'MySQL or MariaDB', port: 3306,
    login: 'CREATE USER \'silo_reader\'@\'%\' IDENTIFIED BY \'…\';\nGRANT SELECT, SHOW VIEW ON your_database.* TO \'silo_reader\'@\'%\';' },
  sqlserver: { label: 'SQL Server', port: 1433,
    login: 'CREATE LOGIN silo_reader WITH PASSWORD = \'…\';\nUSE your_database;\nCREATE USER silo_reader FOR LOGIN silo_reader;\nALTER ROLE db_datareader ADD MEMBER silo_reader;' },
  oracle: { label: 'Oracle', port: 1521,
    login: 'CREATE USER silo_reader IDENTIFIED BY "…";\nGRANT CREATE SESSION TO silo_reader;\nGRANT SELECT ANY TABLE TO silo_reader;' },
};

export function ConnectDatabaseDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const say = useToast();
  const pools = useQuery('listAgentPools', {});
  const connect = useMutation('connectDatabase', { invalidates: ['listConnections'] });
  const owning = useOwningScope({ error: fieldError(connect.error, 'owningScopeId') });
  const [engine, setEngine] = useState<Engine>('postgres');
  const [name, setName] = useState('');
  const [poolId, setPoolId] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('');
  const [database, setDatabase] = useState('');
  const [sslmode, setSslmode] = useState<'require' | 'verify-full' | 'disable'>('require');
  const live = (pools.data?.pools ?? []).filter((p) => p.status === 'active');
  const portValue = port.trim() === '' ? ENGINES[engine].port : Number(port);
  const portOk = Number.isInteger(portValue) && portValue >= 1 && portValue <= 65_535;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const owningScopeId = await owning.resolve();
    if (owningScopeId === undefined) return;
    const r = await connect.run({ body: {
      name: name.trim(), engine, agentPoolId: poolId, owningScopeId, host: host.trim(), port: portValue, database: database.trim(),
      ...(engine === 'postgres' ? { sslmode } : {}),
    } });
    if (!r.ok) return;
    say(`${name.trim()} created: give its login, and Silo reads its tables`);
    router.push(hrefWith('/connect/connections/', { connection: r.data.connectionId, tab: 'setup' }) as never);
  };
  const reason = name.trim() === '' ? 'Give it a name first' : poolId === '' ? 'Choose the Silo Agent that reaches it'
    : host.trim() === '' ? 'Give its host' : !portOk ? 'Its port is a number from 1 to 65535' : database.trim() === '' ? 'Give the database\'s name' : undefined;
  return (
    <Dialog open={open} onClose={onClose} title="Connect a database" size="lg" busy={connect.pending}
      description="Silo reads your database where it is, through a Silo Agent on your network, and never copies it. Next you give it a read-only login, and Silo reads the tables, columns and keys the database declares.">
      <form onSubmit={submit} className={styles.form}>
        <div className={styles.split}>
          <SelectField label="Database" value={engine} onChange={(e) => setEngine(e.target.value as Engine)}
            options={(Object.keys(ENGINES) as Engine[]).map((k) => ({ value: k, label: ENGINES[k].label }))} />
          <TextField label="Name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} data-autofocus
            placeholder="For example: Orders database" hint="How people will know it." error={fieldError(connect.error, 'name')} />
        </div>
        {pools.data !== undefined && live.length === 0 ? (
          <Banner tone="warn" title="First, a Silo Agent on your network">
            Silo reaches a database inside your network through a Silo Agent: a small program you install on a machine that can reach the database.
            It connects out to Silo, so nothing connects in. <Link href="/connect/agents/?new=1">Set one up in Agents</Link>, then come back here.
          </Banner>
        ) : (
          <SelectField label="Silo Agent" required value={poolId} onChange={(e) => setPoolId(e.target.value)} placeholder="The agent on the database's network"
            options={live.map((p) => ({ value: p.id, label: p.name }))} hint="Its host must reach the database's address and port." />
        )}
        <div className={styles.split}>
          <TextField label="Host" required value={host} onChange={(e) => setHost(e.target.value)} placeholder="db.internal or 10.0.0.12" autoCapitalize="none" spellCheck={false}
            hint="As the agent's host reaches it." error={fieldError(connect.error, 'host')} />
          <TextField label="Port" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} placeholder={String(ENGINES[engine].port)}
            error={port.trim() !== '' && !portOk ? 'A number from 1 to 65535' : fieldError(connect.error, 'port')} />
        </div>
        <TextField label="Database name" required value={database} onChange={(e) => setDatabase(e.target.value)} autoCapitalize="none" spellCheck={false}
          hint={engine === 'oracle' ? 'Its service name.' : 'The database on that server Silo should read.'} error={fieldError(connect.error, 'database')} />
        {engine === 'postgres' ? (
          <SelectField label="Encryption" value={sslmode} onChange={(e) => setSslmode(e.target.value as typeof sslmode)} options={[
            { value: 'require', label: 'Encrypted (recommended)' }, { value: 'verify-full', label: 'Encrypted, and its certificate checked' },
            { value: 'disable', label: 'Not encrypted (only on a private network)' },
          ]} />
        ) : null}
        {owning.field}
        <details className={styles.disclosure}>
          <summary>Which login should Silo use?</summary>
          <p className={styles.muted}>One that may only read. Your database administrator can make one like this, then you give it on the next page:</p>
          <pre className={styles.code}>{ENGINES[engine].login}</pre>
        </details>
        {connect.error !== undefined && ['name', 'host', 'port', 'database', 'owningScopeId'].every((f) => fieldError(connect.error, f) === undefined) ? <ErrorMessage error={connect.error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={connect.pending}>Cancel</Button>
          <Button type="submit" variant="primary" pending={connect.pending || owning.pending} blocked={connect.blocked ?? reason}>Create the connection</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}
