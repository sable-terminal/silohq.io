// What one column of a system means to Silo, and how it knows (D411): the system said so (a declared key), Silo found it
// from the values (a link, a date written YYYYMMDD, yes and no), or a person said so (a code's meaning, a column's name);
// else it is read from its name and type. Pure, for a system's page and for the organisation's map.

import type { Output } from '../../api/client.api.ts';

export type Manifest = Output<'readOntology'>;
type ObjectType = Manifest['objectTypes'][number];
type Property = ObjectType['properties'][number];

export interface Row { property: Property; field: string; meaning: string; how: 'system' | 'values' | 'person' | 'name' }

export const HOW: Record<Row['how'], { label: string; tone: 'ok' | 'info' | 'neutral' }> = {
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
export function meaningOf(t: ObjectType, p: Property, connectionId: string, manifest: Manifest): Row | undefined {
  const m = p.mappings.find((x) => x.connectionId === connectionId);
  if (m === undefined) return undefined;
  // A name that is the column's own, however it is cased (NOTE as Note), is read from the name, not said by a person.
  const named = p.displayName.toLowerCase() !== plainName(m.fieldPath).toLowerCase();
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

