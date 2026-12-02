'use client';

// What Silo understands of a system (D411, the twin's map): every type it made of the system's tables, and for each of
// its columns what Silo takes it to mean and how it knows: the system said so (a declared key), Silo found it from the
// values (a link, a date written YYYYMMDD, yes and no), or a person said so (a code's meaning, a column's name). With
// the questions still waiting on a person, so nothing Silo is unsure of is hidden. Read from the model as the reader sees it.

import { useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Panel } from '../../components/page.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { useQuery } from '../../data/query.data.ts';
import styles from './connect.view.module.css';

type Manifest = Output<'readOntology'>;
type ObjectType = Manifest['objectTypes'][number];
type Property = ObjectType['properties'][number];

interface Row { property: Property; field: string; meaning: string; how: 'system' | 'values' | 'person' | 'name' }

const HOW: Record<Row['how'], { label: string; tone: 'ok' | 'info' | 'neutral' }> = {
  system: { label: 'The system says', tone: 'ok' },
  person: { label: 'A person said', tone: 'ok' },
  values: { label: 'Found from the values', tone: 'info' },
  name: { label: 'From its name and type', tone: 'neutral' },
};

const KIND: Record<string, string> = {
  string: 'Text', integer: 'A whole number', decimal: 'A number', boolean: 'Yes or no', date: 'A date', timestamp: 'A date and time', enum: 'One of a set',
};
const plainName = (field: string) => field.replace(/[_\-.]+/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase());

/** What one column means to Silo, and how it knows (pure). */
function meaningOf(t: ObjectType, p: Property, connectionId: string, manifest: Manifest): Row | undefined {
  const m = p.mappings.find((x) => x.connectionId === connectionId);
  if (m === undefined) return undefined;
  const named = p.displayName !== plainName(m.fieldPath);
  const typeName = (id: string) => manifest.objectTypes.find((x) => x.id === id)?.pluralName ?? 'another type';
  if (p.identityId === t.primaryKeyPropertyIdentityId) return { property: p, field: m.fieldPath, meaning: `Identifies each ${t.displayName.toLowerCase()}`, how: 'system' };
  // A key of another type's records: the link it holds, declared by the system or found from the values.
  for (const l of manifest.linkTypes.filter((x) => x.status === 'active')) {
    const r = l.routes.find((x) => x.connectionId === connectionId && x.sourceObject === m.sourceObject && x.foreignKeyField === m.fieldPath);
    if (r === undefined) continue;
    const other = l.fromTypeId === t.id ? l.toTypeId : l.fromTypeId;
    const across = r.referencedConnectionId !== undefined && r.referencedConnectionId !== connectionId;
    return { property: p, field: m.fieldPath, meaning: `Links to ${typeName(other)}${across ? ' in another system' : ''}`, how: r.origin === 'declared_fk' ? 'system' : r.origin === 'person_declared' ? 'person' : 'values' };
  }
  if (m.valueMap !== null && p.dataType === 'enum') {
    return { property: p, field: m.fieldPath, meaning: `One of: ${Object.entries(m.valueMap).map(([code, meaning]) => `${meaning} (${code})`).join(', ')}`, how: 'person' };
  }
  if (m.valueMap !== null && p.dataType === 'boolean') {
    return { property: p, field: m.fieldPath, meaning: `Yes or no (${Object.entries(m.valueMap).map(([code, v]) => `${code} is ${v === 'true' ? 'yes' : 'no'}`).join(', ')})`, how: 'values' };
  }
  const written = p.typeParams?.['written'];
  if (p.dataType === 'date' && written === 'yyyymmdd') return { property: p, field: m.fieldPath, meaning: 'A date, written YYYYMMDD in the system', how: 'values' };
  const currency = p.typeParams?.['currencyProperty'];
  if (typeof currency === 'string') {
    const c = t.properties.find((x) => x.apiName === currency);
    return { property: p, field: m.fieldPath, meaning: `An amount of money, in the currency in ${c?.displayName ?? currency}`, how: 'name' };
  }
  const title = p.identityId === t.titlePropertyIdentityId ? `; what one ${t.displayName.toLowerCase()} is called` : '';
  return { property: p, field: m.fieldPath, meaning: `${KIND[p.dataType] ?? p.dataType}${title}`, how: named ? 'person' : 'name' };
}

/** The map for one live system, under its setup questions. */
export function Understanding({ connectionId, name }: { connectionId: string; name: string }) {
  const ontology = useQuery('readOntology', { query: {} }, { staleMs: 60_000 });
  const questions = useQuery('listConnectionSetupQuestions', { params: { connectionId } }, { staleMs: 10 * 60_000 });
  const [open, setOpen] = useState(false);
  if (ontology.data === undefined) return null;
  const manifest = ontology.data;
  const types = manifest.objectTypes.filter((t) => t.status !== 'retired' && t.contributingObjects.some((c) => c.connectionId === connectionId));
  if (types.length === 0) return null;
  const rows = types.map((t) => ({ t, rows: t.properties.filter((p) => p.status !== 'retired').flatMap((p) => meaningOf(t, p, connectionId, manifest) ?? []) }));
  const fields = rows.reduce((n, r) => n + r.rows.length, 0);
  const known = rows.reduce((n, r) => n + r.rows.filter((x) => x.how !== 'name').length, 0);
  const waiting = questions.data?.questions.length;
  return (
    <Panel>
      <div className={styles.next}>
        <div>
          <h2 className={styles.subheading}>What Silo understands of {name}</h2>
          <p className={styles.muted}>
            {types.length} {types.length === 1 ? 'type' : 'types'} and {fields} columns: {known} known from the system, its values or a person; the rest read from their names and types.
            {waiting === undefined ? '' : waiting === 0 ? ' Nothing waits on you.' : ` ${waiting} ${waiting === 1 ? 'question waits' : 'questions wait'} on you above.`}
          </p>
        </div>
        <Button variant="secondary" onClick={() => setOpen(!open)}>{open ? 'Hide the columns' : 'Show every column'}</Button>
      </div>
      {open ? rows.map(({ t, rows: columns }) => (
        <div key={t.id} className={styles.stack}>
          <h3 className={styles.subheading}>{t.pluralName}</h3>
          <DataTable label={`What Silo understands of ${t.pluralName}`} dense rows={columns} rowKey={(r) => r.property.identityId} columns={[
            { id: 'field', header: 'Column', cell: (r) => <span className={styles.mono}>{r.field}</span>, width: 'sm', primary: true },
            { id: 'name', header: 'Called', cell: (r) => r.property.displayName, width: 'md' },
            { id: 'meaning', header: 'What it means', cell: (r) => r.meaning },
            { id: 'how', header: 'How Silo knows', cell: (r) => <Badge tone={HOW[r.how].tone}>{HOW[r.how].label}</Badge>, width: 'md' },
          ]} />
        </div>
      )) : null}
    </Panel>
  );
}
