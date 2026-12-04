'use client';

// Your model (docs/siloPersonalModel.doc.md; 4 Dec 2026): a person's own names for what Silo shows, which Silo uses for
// them alone (Explore, Ask, Home), and each time an administrator looked at them. Their names change nobody's access and
// nobody else's view: the organisation's model keeps its own names.

import { useState, type FormEvent } from 'react';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField, TextField } from '../../components/field.component.tsx';
import { Page, Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import type { Output } from '../../api/client.api.ts';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useVocabulary, type Lookup } from '../../hooks/vocabulary.hook.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import styles from './account.view.module.css';

type OwnName = Output<'readMyModel'>['names'][number];

/** "Vendor" to "Vendors": a first guess at the word for more than one, which the person may change. */
export function pluralOf(word: string): string {
  const w = word.trim();
  if (w === '') return '';
  if (/[^aeiou]y$/i.test(w)) return `${w.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/i.test(w)) return `${w}es`;
  return `${w}s`;
}

/** What a name is for, in the organisation's words: "Suppliers", or "Suppliers: Name". */
export function namedThing(n: Pick<OwnName, 'elementKind' | 'elementId' | 'objectTypeId'>, lookup: Lookup | undefined): string | undefined {
  if (lookup === undefined) return undefined;
  if (n.elementKind === 'object_type') return lookup.types.has(n.elementId) ? lookup.organisationTypeName(n.elementId, true) : undefined;
  const type = n.objectTypeId === null ? undefined : lookup.types.get(n.objectTypeId);
  const property = lookup.properties.get(n.elementId);
  return type === undefined || property === undefined ? undefined : `${lookup.organisationTypeName(type.id, true)}: ${lookup.organisationPropertyName(n.elementId)}`;
}

/** Their name as they read it: "Makers (one: Maker)" for a type, the name for a property. */
const theirWords = (n: Pick<OwnName, 'name' | 'pluralName'>) => (n.pluralName !== null && n.pluralName !== n.name ? `${n.pluralName} (one: ${n.name})` : n.name);

/**
 * Giving something your own name: a type, or one of its properties. Opened from Your model, or from a type in Explore
 * (preset). Their own name replaces one they gave before.
 */
export interface NamePreset { typeId: string; propertyId?: string; current?: { name: string; pluralName: string | null } }

export function NameDialog({ open, onClose, preset }: { open: boolean; onClose: () => void; preset?: NamePreset | undefined }) {
  const say = useToast();
  const { data: vocabulary, lookup } = useVocabulary();
  const save = useMutation('setMyName', { invalidates: ['readMyModel', 'readVocabulary'] });
  const [typeId, setTypeId] = useState(preset?.typeId ?? '');
  const [propertyId, setPropertyId] = useState(preset?.propertyId ?? '');
  const [name, setName] = useState(preset?.current?.name ?? '');
  const [many, setMany] = useState<string | undefined>(preset?.current?.pluralName ?? undefined);
  const type = lookup?.types.get(typeId);
  const forType = propertyId === '';
  const plural = many ?? pluralOf(name);
  const types = [...(vocabulary?.objectTypes ?? [])].sort((a, b) => (a.organisationPluralName ?? a.pluralName).localeCompare(b.organisationPluralName ?? b.pluralName));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (type === undefined || name.trim() === '') return;
    const r = await save.run({
      body: forType
        ? { elementKind: 'object_type', elementId: type.id, name: name.trim(), ...(plural.trim() === '' ? {} : { pluralName: plural.trim() }) }
        : { elementKind: 'property', elementId: propertyId, objectTypeId: type.id, name: name.trim() },
    });
    if (r.ok) {
      say(`Silo calls ${forType ? 'them' : 'it'} ${forType && plural.trim() !== '' ? plural.trim() : name.trim()} for you now: only you see this name`);
      onClose();
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Call something by your own name"
      description="Silo uses your name for you alone, in Ask, Explore and Home. Everyone else keeps the organisation's name, and nobody's access changes.">
      <form className={styles.enrol} onSubmit={(e) => void submit(e)} aria-label="Your own name">
        <SelectField label="Kind of thing" value={typeId} placeholder="Choose one" onChange={(e) => { setTypeId(e.target.value); setPropertyId(''); }}
          options={types.map((t) => ({ value: t.id, label: t.organisationPluralName ?? t.pluralName }))} />
        {type !== undefined ? (
          <SelectField label="What to name" value={propertyId} onChange={(e) => setPropertyId(e.target.value)}
            options={[{ value: '', label: `${type.organisationPluralName ?? type.pluralName} themselves` },
              ...type.properties.map((p) => ({ value: p.identityId, label: `Their ${(p.organisationName ?? p.displayName).toLowerCase()}` }))]} />
        ) : null}
        <TextField label={forType ? 'What you call one' : 'What you call it'} required value={name} maxLength={200}
          onChange={(e) => setName(e.target.value)} placeholder={forType ? 'Vendor' : 'Trading name'} />
        {forType ? (
          <TextField label="What you call more than one" value={plural} maxLength={200} onChange={(e) => setMany(e.target.value)} />
        ) : null}
        {save.error !== undefined ? <ErrorMessage error={save.error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={save.pending}>Cancel</Button>
          <Button type="submit" variant="primary" pending={save.pending} disabled={type === undefined || name.trim() === ''}>Use my name</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

export function YourModel() {
  const say = useToast();
  const model = useQuery('readMyModel', {});
  const { lookup } = useVocabulary();
  const remove = useMutation('removeMyName', { invalidates: ['readMyModel', 'readVocabulary'] });
  const [naming, setNaming] = useState<NamePreset | 'new' | undefined>(undefined);
  usePageContext({});
  return (
    <Page title="Your model" width="narrow"
      description="Your own words for what Silo shows. Silo uses them for you alone, in Ask, Explore and Home. Everyone else, and the organisation's model, keep the organisation's names."
      actions={<Button variant="primary" icon="edit" onClick={() => setNaming('new')}>Name something</Button>}>
      <Banner title="Your administrators can see your model">
        Each time one of them looks at it, Silo records it in the audit log and lists it here, under Who has looked.
      </Banner>
      <Section title="Your names" description="Ask understands your words, and Explore and Home show them. A name changes what you see things called, never what you may see.">
        <QueryView query={model} what="Your names" isEmpty={(d) => d.names.length === 0}
          empty={<EmptyNote>You have not named anything yet. Choose Name something, or Call them something else on any kind of thing in Explore.</EmptyNote>}>
          {(d) => (
            <DataTable label="Your names" rows={d.names} rowKey={(n) => n.id} columns={[
              { id: 'theirs', header: 'The organisation calls it', primary: true, cell: (n) => namedThing(n, lookup) ?? <span className={styles.muted}>Something you can no longer see</span> },
              { id: 'yours', header: 'You call it', cell: (n) => theirWords(n) },
              { id: 'act', header: <span className="visually-hidden">Change or remove</span>, align: 'end', cell: (n) => (
                <span className={styles.actions}>
                  {namedThing(n, lookup) !== undefined ? (
                    <Button size="sm" variant="ghost" onClick={() => setNaming({ ...(n.elementKind === 'object_type' ? { typeId: n.elementId } : { typeId: n.objectTypeId!, propertyId: n.elementId }), current: n })}>Change</Button>
                  ) : null}
                  <Button size="sm" variant="ghost" pending={remove.pending}
                    onClick={() => void remove.run({ params: { nameId: n.id } }).then((r) => r.ok && say(`Removed: Silo uses the organisation's name for it again`))}>Remove</Button>
                </span>
              ) },
            ]} />
          )}
        </QueryView>
        {remove.error !== undefined ? <ErrorMessage error={remove.error} /> : null}
      </Section>
      <Section title="Who has looked" description="Each time an administrator looked at your model, newest first.">
        <QueryView query={model} what="Who has looked" isEmpty={(d) => d.reads.length === 0} empty={<EmptyNote>No administrator has looked at your model.</EmptyNote>}>
          {(d) => (
            <DataTable label="Who has looked" rows={d.reads} rowKey={(r) => `${r.readAt}:${r.readByName}`} columns={[
              { id: 'who', header: 'Who', primary: true, cell: (r) => r.readByName },
              { id: 'when', header: 'When', cell: (r) => <Time value={r.readAt} /> },
            ]} />
          )}
        </QueryView>
      </Section>
      {naming !== undefined ? <NameDialog open onClose={() => setNaming(undefined)} preset={naming === 'new' ? undefined : naming} /> : null}
    </Page>
  );
}
