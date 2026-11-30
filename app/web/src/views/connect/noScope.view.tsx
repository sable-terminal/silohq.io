'use client';

// When no scope lets the person create a connection (a new organisation has none until someone
// makes one): what a scope is, in a line, and, for someone who may make one, a field to name it
// and make it here (the organisation's first scope type made with it where there is none).
// Anyone else is told who can. Inside a dialog's form, so it is buttons, never a form of its own.

import Link from 'next/link';
import { useState } from 'react';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { TextField } from '../../components/field.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, usePermit, useQuery } from '../../data/query.data.ts';
import styles from './connect.view.module.css';

function CreateScope() {
  const say = useToast();
  const types = useQuery('listScopeTypes', {});
  const createType = useMutation('createScopeType', { invalidates: ['listScopeTypes'] });
  const create = useMutation('createScope', { invalidates: ['listMyPermittedScopes', 'listScopes'] });
  const [name, setName] = useState('');
  const make = async () => {
    let typeId = types.data?.scopeTypes[0]?.id;
    if (typeId === undefined) {
      const made = await createType.run({ body: { name: 'Team' } });
      if (!made.ok) return;
      typeId = made.data.id;
    }
    const r = await create.run({ body: { name: name.trim(), scopeTypeId: typeId } });
    if (r.ok) say(`${r.data.name} made: it owns this connection`);
  };
  const error = createType.error ?? create.error;
  return (
    <div className={styles.stack} data-grow-host="">
      <TextField label="Name the team or department that will own it" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} placeholder="Operations" />
      {error !== undefined ? <ErrorMessage error={error} /> : null}
      <div>
        <Button variant="primary" pending={createType.pending || create.pending} blocked={create.blocked} disabled={name.trim() === ''} onClick={() => void make()}>Create the scope</Button>
      </div>
      <p className={styles.muted}>More scopes, and who belongs to each, in <Link href="/settings/scopes/">Settings, Scopes</Link>.</p>
    </div>
  );
}

export function NoScope({ scopes }: { scopes: readonly unknown[] | undefined }) {
  const permit = usePermit('createScope');
  if (scopes === undefined || scopes.length > 0) return null;
  return (
    <div className={styles.stack} data-grow-host="">
      <Banner tone="info" title="First, a scope to own it">
        A scope is a team or department of your organisation, such as Operations or Finance. Every connection belongs to one, which decides who may manage it.
        There is none you may use yet.
      </Banner>
      {permit.allowed === true ? <CreateScope /> : (
        <p className={styles.muted}>Ask an admin to create one in <Link href="/settings/scopes/">Settings, Scopes</Link>, or to let you create connections in an existing one.</p>
      )}
    </div>
  );
}
