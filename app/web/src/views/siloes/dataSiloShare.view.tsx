'use client';

// Sharing with other organisations in this Silo (ENG-691; Tommy, 22 December 2026, D-18). Both sides approve, each a
// super admin (org.sharing.manage across the organisation):
// - Share: choose tables of one of your own databases, and which of their columns; Silo gives a code once, to send to
//   the other organisation. It works once, for seven days. Nothing names them until they accept.
// - Accept a share: enter the code you were sent, see who is sharing what, name the database it becomes here, accept.
//   You give your own people read access to it; nobody here can write it. You may copy it into your own databases, and
//   a copy stays if the share ends: said before you accept.
// - "Shares" lists what your organisation shares and with whom; withdrawing one ends their access at once. A share you
//   received ends when you drop its database.

import { useMemo, useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { CopyButton } from '../../components/copy.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { FormActions, TextField } from '../../components/field.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { plural } from '../../utils/format.util.ts';
import styles from './siloes.view.module.css';

type Share = Output<'listDataSiloShares'>['shares'][number];
type Offer = Output<'readDataSiloShareOffer'>;

const NAME = /^[a-z][a-z0-9_]{0,39}$/;
const COPY_NOTE = 'They can copy what you share into their own databases. A copy stays if the share ends, as with any data you send.';

function stateOf(s: Share): { label: string; tone: 'ok' | 'info' | 'neutral' | 'warn' } {
  if (s.status === 'active') return { label: `Shared with ${s.receivingOrganisation ?? 'another organisation'}`, tone: 'ok' };
  if (s.status === 'offered') return { label: 'Offered, not yet accepted', tone: 'info' };
  if (s.status === 'expired') return { label: 'Offer ran out', tone: 'warn' };
  return { label: s.endedReason === 'ended_by_receiver' ? 'Ended by them' : s.endedReason === 'database_dropped' ? 'Ended: database dropped' : 'Withdrawn', tone: 'neutral' };
}

const whatOf = (objects: Share['objects']): string => objects.map((o) => (o.columns === null ? o.table : `${o.table} (${o.columns.join(', ')})`)).join('; ');

/** Share tables of one of the organisation's own databases with another organisation. */
export function ShareDatabaseDialog({ databaseId, databaseName, onClose }: { databaseId: string; databaseName: string; onClose: () => void }) {
  const say = useToast();
  const read = useQuery('readDataSiloDatabase', { params: { databaseId } });
  const offer = useMutation('offerDataSiloShare', { invalidates: ['listDataSiloShares'] });
  const tables = useMemo(() => read.data?.tables ?? [], [read.data]);
  const [chosen, setChosen] = useState<Record<string, Set<string>>>({});
  const [name, setName] = useState(`${databaseName}_shared`.slice(0, 40));
  const [about, setAbout] = useState('');
  const [made, setMade] = useState<{ code: string; share: Share } | undefined>(undefined);

  const toggleTable = (table: string, on: boolean) => setChosen((now) => {
    const next = { ...now };
    if (on) next[table] = new Set(tables.find((t) => t.name === table)?.columns.map((c) => c.name) ?? []);
    else delete next[table];
    return next;
  });
  const toggleColumn = (table: string, column: string, on: boolean) => setChosen((now) => {
    const columns = new Set(now[table]);
    if (on) columns.add(column); else columns.delete(column);
    return { ...now, [table]: columns };
  });
  const objects = Object.entries(chosen).map(([table, columns]) => {
    const all = tables.find((t) => t.name === table)?.columns.length ?? 0;
    return { table, ...(columns.size === all ? {} : { columns: [...columns] }) };
  });
  const ready = objects.length > 0 && Object.values(chosen).every((c) => c.size > 0) && NAME.test(name);

  const go = async () => {
    const r = await offer.run({ body: { databaseId, name, ...(about.trim() === '' ? {} : { description: about.trim() }), objects } });
    if (r.ok) {
      setMade(r.data);
      say('Share offered');
    }
  };

  if (made !== undefined) {
    return (
      <Dialog open onClose={onClose} title={`${made.share.name} is offered`}>
        <div className={styles.stack}>
          <Banner tone="ok" title="Send this code to the organisation you are sharing with">
            <p>Their super admin enters it under Data Silo, Accept a share. It works once, until <Time value={made.share.offerExpiresAt} />. Silo shows it only now.</p>
          </Banner>
          <p className={styles.rowEnd}><span className={styles.mono}>{made.code}</span><CopyButton value={made.code} label="Copy the code" /></p>
          <p className={styles.muted}>{COPY_NOTE}</p>
          <FormActions><Button variant="primary" onClick={onClose}>Done</Button></FormActions>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog open onClose={onClose} title={`Share from ${databaseName}`} size="lg" busy={offer.pending}
      description="Another organisation in this Silo reads what you choose, and nothing else. They cannot change it, and you can withdraw it at any time.">
      <div className={styles.stack}>
        <QueryView query={read} what="the database's tables" isEmpty={(d) => d.tables.length === 0} empty={<EmptyNote>This database has no tables to share yet.</EmptyNote>}>
          {() => (
            <DataTable label="Tables to share" dense rows={tables} rowKey={(t) => t.name} columns={[
              { id: 'use', header: 'Share', width: 'sm', cell: (t) => (
                <input type="checkbox" aria-label={`Share ${t.name}`} checked={chosen[t.name] !== undefined} onChange={(e) => toggleTable(t.name, e.target.checked)} />
              ) },
              { id: 'table', header: 'Table', primary: true, cell: (t) => <span className={styles.mono}>{t.name}</span> },
              { id: 'columns', header: 'Columns shared', cell: (t) => (chosen[t.name] === undefined ? <span className={styles.muted}>Not shared</span> : (
                <span className={styles.rowEnd}>
                  {t.columns.map((c) => (
                    <label key={c.name} className={styles.mono}>
                      <input type="checkbox" aria-label={`Share ${t.name}.${c.name}`} checked={chosen[t.name]!.has(c.name)} onChange={(e) => toggleColumn(t.name, c.name, e.target.checked)} /> {c.name}
                    </label>
                  ))}
                </span>
              )) },
            ]} />
          )}
        </QueryView>
        <TextField label="Name of the share" value={name} onChange={(e) => setName(e.target.value.toLowerCase())}
          hint="Lower-case letters, digits and underscores. They choose the name it has on their side." />
        <TextField label="About it (optional)" value={about} onChange={(e) => setAbout(e.target.value)} />
        <p className={styles.muted}>{COPY_NOTE}</p>
        {offer.error !== undefined ? <ErrorMessage error={offer.error} /> : null}
        <FormActions>
          <Button variant="primary" pending={offer.pending} blocked={offer.blocked} disabled={!ready} onClick={() => void go()}>Offer the share</Button>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
        </FormActions>
      </div>
    </Dialog>
  );
}

/** Accept a share another organisation offered, by the code they sent. */
export function AcceptShareButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Accept a share</Button>
      {open ? <AcceptShareDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function AcceptShareDialog({ onClose }: { onClose: () => void }) {
  const say = useToast();
  const lookup = useMutation('readDataSiloShareOffer');
  const accept = useMutation('acceptDataSiloShare', { invalidates: ['readDataSilo'] });
  const [code, setCode] = useState('');
  const [seen, setSeen] = useState<Offer | undefined>(undefined);
  const [name, setName] = useState('');

  const readIt = async () => {
    const r = await lookup.run({ body: { code: code.trim() } });
    if (r.ok) {
      setSeen(r.data);
      setName(r.data.name);
    }
  };
  const go = async () => {
    const r = await accept.run({ body: { code: code.trim(), name } });
    if (r.ok) {
      say(`${r.data.name} is shared with you`);
      onClose();
    }
  };

  return (
    <Dialog open onClose={onClose} title="Accept a share" busy={lookup.pending || accept.pending}
      description="Enter the code another organisation sent you. You see what they share before you accept it.">
      <div className={styles.stack}>
        <TextField label="Code" value={code} onChange={(e) => { setCode(e.target.value); setSeen(undefined); }} hint="32 letters, digits, dashes and underscores." />
        <FormActions>
          <Button variant={seen === undefined ? 'primary' : 'secondary'} pending={lookup.pending} disabled={code.trim().length !== 32} onClick={() => void readIt()}>Read the offer</Button>
        </FormActions>
        {lookup.error !== undefined ? <ErrorMessage error={lookup.error} /> : null}
        {seen !== undefined ? (
          <>
            <Banner title={`${seen.from} shares ${plural(seen.objects.length, 'table')} with you`}>
              <p>{seen.description ?? seen.name}: <span className={styles.mono}>{whatOf(seen.objects)}</span>.</p>
              <p>The offer runs out <Time value={seen.offerExpiresAt} />.</p>
            </Banner>
            <TextField label="Name of the database here" value={name} onChange={(e) => setName(e.target.value.toLowerCase())}
              hint="You can read it at once under this name; give your people access as to any database. Nobody here can change it." />
            <p className={styles.muted}>Your people can copy what is shared into your own databases. A copy stays if {seen.from} withdraws the share; the share itself ends at once.</p>
            {accept.error !== undefined ? <ErrorMessage error={accept.error} /> : null}
            <FormActions>
              <Button variant="primary" pending={accept.pending} blocked={accept.blocked} disabled={!NAME.test(name)} onClick={() => void go()}>Accept the share</Button>
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
            </FormActions>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}

/** What the organisation shares, and with whom. */
export function Shares({ names }: { names: ReadonlyMap<string, string> }) {
  const list = useQuery('listDataSiloShares', { query: { limit: 100 } });
  const withdraw = useMutation('withdrawDataSiloShare', { invalidates: ['listDataSiloShares'] });
  const [ending, setEnding] = useState<Share | undefined>(undefined);
  return (
    <Section title="Shares" description="What your organisation shares with other organisations in this Silo, and with whom.">
      <QueryView query={list} what="your shares" isEmpty={(d) => d.shares.length === 0}
        empty={<EmptyNote>None yet. Share tables from a database, under Databases.</EmptyNote>}>
        {(d) => (
          <DataTable label="Shares" dense rows={d.shares} rowKey={(s) => s.id} columns={[
            { id: 'name', header: 'Share', primary: true, cell: (s) => <span className={styles.mono}>{s.name}</span> },
            { id: 'from', header: 'From', cell: (s) => names.get(s.databaseId) ?? 'a dropped database' },
            { id: 'what', header: 'Tables', cell: (s) => <span className={styles.mono}>{whatOf(s.objects)}</span> },
            { id: 'state', header: 'State', cell: (s) => <Badge tone={stateOf(s).tone}>{stateOf(s).label}</Badge> },
            { id: 'when', header: 'Offered', width: 'sm', cell: (s) => <Time value={s.offeredAt} /> },
            ...(d.canShare ? [{ id: 'act', header: <span className="visually-hidden">Act</span>, align: 'end' as const, cell: (s: Share) => (
              s.status === 'active' || s.status === 'offered' ? <Button size="sm" variant="ghost" onClick={() => setEnding(s)}>Withdraw</Button> : null
            ) }] : []),
          ]} />
        )}
      </QueryView>
      <ConfirmDialog open={ending !== undefined} onClose={() => setEnding(undefined)} title={`Withdraw ${ending?.name ?? ''}?`} confirmLabel="Withdraw it" tone="danger" done="Withdrawn"
        onConfirm={() => withdraw.run({ params: { shareId: ending!.id } })}>
        <p>{ending?.status === 'active'
          ? `${ending.receivingOrganisation ?? 'They'} can no longer read it, from now. Copies they made stay theirs.`
          : 'The code stops working, and nobody can accept it.'}</p>
      </ConfirmDialog>
    </Section>
  );
}
