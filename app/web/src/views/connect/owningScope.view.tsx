'use client';

// Which team a new connection belongs to, wherever one is made (a connection from the catalogue, connecting by name or from
// documentation, the connector builder, the AI engineer). ENG-762 (Tommy, 26 Dec 2026): not asked. It is the maker's own team,
// whose admins manage it; a super admin may give it to any team, or keep it organisation-wide (the organisation-wide team,
// which is where theirs goes when they are in no team); someone in several teams may pick another of theirs. Where the
// person may add no connection, the field says why, by the organisation's rule (anyone, team admins, or super admins only,
// set in Settings, Teams). connect-registry decides the default (readConnectionTeam); the rule itself is the policy
// service's, so what is offered is what would be allowed.

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Banner } from '../../components/banner.component.tsx';
import { SelectField } from '../../components/field.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { useQuery } from '../../data/query.data.ts';
import styles from './connect.view.module.css';

export interface OwningScope {
  /** The field, where the form shows the team. */
  field: ReactNode;
  /** Whether the form may be sent: a team to give it. */
  ready: boolean;
  pending: boolean;
  /** The team chosen, or the default; undefined where there is none (the field says why). */
  resolve: () => Promise<string | undefined>;
}

type Team = NonNullable<Output<'readConnectionTeam'>['default']>;

const SETTINGS = <Link href="/settings/scopes/">Settings, Teams</Link>;

/** A team as the field names it. */
const named = (team: Team): string => (team.organisationWide ? `${team.name} (whole organisation)` : team.yours ? `${team.name} (your team)` : team.name);

export function useOwningScope(options: { label?: string; error?: string | undefined } = {}): OwningScope {
  const label = options.label ?? 'Team';
  const read = useQuery('readConnectionTeam', {});
  const [chosen, setChosen] = useState('');
  const data = read.data;
  const scopeId = chosen !== '' ? chosen : data?.default?.scopeId ?? '';

  let field: ReactNode;
  if (read.status === 'error') {
    field = <ErrorMessage error={read.error} onRetry={read.refetch} />;
  } else if (data === undefined) {
    field = <p className={styles.muted} role="status">Reading your team…</p>;
  } else if (data.default === null) {
    field = (
      <Banner tone="warn" title="You cannot add connections">
        {data.rule === 'super_admins' ? 'In your organisation only super admins add connections. Ask one of them to add it.'
          : data.rule === 'team_admins' ? 'In your organisation team admins and super admins add connections. Ask your team\'s admin to add it.'
            : <>You are not in a team that may add connections. Ask an admin to add you to one in {SETTINGS}.</>}
      </Banner>
    );
  } else if (data.superAdmin || data.choices.length > 1) {
    field = (
      <SelectField label={label} required value={scopeId} onChange={(e) => setChosen(e.target.value)} error={options.error}
        hint={data.superAdmin ? 'Its admins manage it. Keep it organisation-wide, where super admins manage it, or give it to a team.'
          : 'Its admins manage it.'}
        options={data.choices.map((t) => ({ value: t.scopeId, label: named(t) }))} />
    );
  } else {
    field = (
      <p className={styles.muted}>
        {label}: <strong>{named(data.default)}</strong>. Its admins manage this connection.
      </p>
    );
  }

  return {
    field,
    ready: scopeId !== '',
    pending: false,
    resolve: async () => (scopeId === '' ? undefined : scopeId),
  };
}
