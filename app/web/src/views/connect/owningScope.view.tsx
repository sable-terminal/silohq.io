'use client';

// Who owns a new connection, wherever one is made (the connector builder, a connection from the
// catalogue, the AI FDE), in the form's own field: a choice of the scopes where the person may
// create connections, called teams, as people call them; or, in an organisation with none yet,
// a name for its first, made as the form is sent (with the organisation's first scope type,
// Team, where it has none), so there is no step of its own to find. That name starts as
// Operations, to keep or change (ENG-760), so a new organisation's first connection asks for
// nothing it cannot answer at once. Someone who may not make one
// is told who can, in the field's place.

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { Banner } from '../../components/banner.component.tsx';
import { SelectField, TextField } from '../../components/field.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { useMutation, usePermit, useQuery } from '../../data/query.data.ts';

export interface OwningScope {
  /** The field, where the form asks who owns it. */
  field: ReactNode;
  /** Whether the form may be sent: a team chosen, or a name given for the first. */
  ready: boolean;
  pending: boolean;
  /** The owning scope: the one chosen, or the organisation's first, made now from the name given; undefined when it could not be made (the field says why). */
  resolve: () => Promise<string | undefined>;
}

const SETTINGS = <Link href="/settings/scopes/">Settings, Scopes</Link>;

export function useOwningScope(options: { label?: string; error?: string | undefined } = {}): OwningScope {
  const label = options.label ?? 'Team that owns it';
  const scopes = useQuery('listMyPermittedScopes', { query: { permission: 'connection.create' } });
  const list = scopes.data?.scopes;
  const permit = usePermit('createScope');
  const none = list !== undefined && list.length === 0;
  const making = none && permit.allowed === true;
  const types = useQuery('listScopeTypes', making ? {} : null);
  const createType = useMutation('createScopeType', { invalidates: ['listScopeTypes'] });
  const create = useMutation('createScope', { invalidates: ['listMyPermittedScopes', 'listScopes'] });
  const [chosen, setChosen] = useState('');
  const [name, setName] = useState('Operations');
  const scopeId = chosen || (list?.length === 1 ? list[0]!.id : '');

  const resolve = async (): Promise<string | undefined> => {
    if (!making) return scopeId === '' ? undefined : scopeId;
    let typeId = types.data?.scopeTypes[0]?.id;
    if (typeId === undefined) {
      const made = await createType.run({ body: { name: 'Team' } });
      if (!made.ok) return undefined;
      typeId = made.data.id;
    }
    const made = await create.run({ body: { name: name.trim(), scopeTypeId: typeId } });
    if (!made.ok) return undefined;
    setChosen(made.data.id);
    return made.data.id;
  };

  const failed = createType.error ?? create.error;
  let field: ReactNode;
  if (scopes.status === 'error') {
    field = <ErrorMessage error={scopes.error} onRetry={scopes.refetch} />;
  } else if (list === undefined || (none && permit.allowed === undefined)) {
    field = <SelectField label={label} required disabled value="" placeholder="Reading your teams…" options={[]} />;
  } else if (making) {
    field = (
      <>
        <TextField label={label} required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} placeholder="Operations" error={options.error}
          hint={<>Every connection belongs to a team, which decides who may manage it. Your organisation has none yet, so Silo creates this one with it: keep the name or change it. Teams are kept in {SETTINGS}.</>} />
        {failed !== undefined ? <ErrorMessage error={failed} /> : null}
      </>
    );
  } else if (none) {
    field = (
      <Banner tone="warn" title="No team you may connect for">
        Every connection belongs to a team, which decides who may manage it. Ask an admin to make one in {SETTINGS}, or to let you create connections in one.
      </Banner>
    );
  } else {
    field = (
      <SelectField label={label} required value={scopeId} onChange={(e) => setChosen(e.target.value)} placeholder="Choose a team" error={options.error}
        hint="Who may manage it follows the team: its admins, and people granted it."
        options={list.map((s) => ({ value: s.id, label: `${'  '.repeat(Math.max(0, s.depth - 1))}${s.name}` }))} />
    );
  }

  return {
    field,
    ready: making ? name.trim() !== '' && types.data !== undefined : scopeId !== '',
    pending: createType.pending || create.pending,
    resolve,
  };
}
