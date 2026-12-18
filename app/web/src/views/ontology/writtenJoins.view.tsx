'use client';

// Joins already written down (C.H.A.O.S stage 7, ENG-643): a person who may propose to the model gives Silo the joins an
// organisation's own work already makes (a report's or view's SQL, an export of query history, an integration's
// mapping, a data dictionary). Silo reads the joins and drops the text; each one between two connected systems is a
// link to check against the data before any answer uses it. Nothing is used on the word of what is written alone.

import { useState } from 'react';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField, TextArea, TextField } from '../../components/field.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation } from '../../data/query.data.ts';
import { plural } from '../../utils/format.util.ts';
import { rowsOfJoins } from './relationshipWords.view.ts';

const KINDS = [
  { value: 'report', label: 'A report or dashboard (its SQL)' },
  { value: 'view', label: 'A database view (its SQL)' },
  { value: 'query_history', label: 'Queries people have run (their SQL)' },
  { value: 'integration_mapping', label: 'An integration\'s field mapping (a table)' },
  { value: 'dictionary', label: 'A data dictionary (a table)' },
] as const;
type Kind = (typeof KINDS)[number]['value'];
const isTable = (k: Kind) => k === 'integration_mapping' || k === 'dictionary';

export function WrittenJoinsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const record = useMutation('recordOntologyWrittenJoins', { invalidates: ['listOntologyRelationships'] });
  const say = useToast();
  const [kind, setKind] = useState<Kind>('report');
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const table = isTable(kind);
  const parsed = table ? rowsOfJoins(text) : undefined;
  return (
    <Dialog open={open} onClose={onClose} size="md" title="Add joins already written down"
      description="Silo reads which tables your reports, views, queries, mappings or dictionary join, never their values, and checks each join against the data before any answer uses it.">
      <form onSubmit={async (event) => {
        event.preventDefault();
        const body = table
          ? kind === 'dictionary'
            ? { kind, name: name.trim(), dictionary: parsed!.rows.map((r) => ({ object: r.from.object, field: r.from.field, ...(r.to === undefined ? {} : { references: r.to }), ...(r.description === undefined ? {} : { description: r.description.slice(0, 500) }) })) }
            : { kind, name: name.trim(), mappings: parsed!.rows.filter((r) => r.to !== undefined).map((r) => ({ from: r.from, to: r.to! })) }
          : { kind, name: name.trim(), statements: text.split(/;\s*(?:\n|$)/).map((s) => s.trim()).filter((s) => s !== '') };
        const r = await record.run({ body: body as never });
        if (!r.ok) return;
        const o = r.data;
        const parts = [
          `${plural(o.joins, 'join')} read`, o.entered > 0 ? `${plural(o.entered, 'new link')} to check` : '', o.seen > 0 ? `${plural(o.seen, 'link')} Silo already had` : '',
          o.documented > 0 ? `${plural(o.documented, 'meaning')} documented` : '', o.unresolved > 0 ? `${plural(o.unresolved, 'join')} naming no connected table` : '',
          o.notKeys > 0 ? `${plural(o.notKeys, 'join')} between two fields neither of which is a key` : '', o.unread > 0 ? `${plural(o.unread, 'statement')} Silo could not follow` : '',
        ].filter((x) => x !== '');
        say(`Done: ${parts.join(', ')}.`);
        setText('');
        setName('');
        onClose();
      }}>
        <SelectField label="What is it?" value={kind} onChange={(e) => setKind(e.target.value as Kind)} options={KINDS.map((k) => ({ value: k.value, label: k.label }))} />
        <TextField label="Its name" hint="What it is called where it lives, so the link says what wrote it down." value={name} onChange={(e) => setName(e.target.value)} maxLength={200} required />
        <TextArea label={table ? 'The rows' : 'The SQL'} rows={10} value={text} onChange={(e) => setText(e.target.value)} required
          hint={table
            ? 'One line each, copied from a spreadsheet: the table and field holding the key, then the table and field it refers to' + (kind === 'dictionary' ? ', then what the field is.' : '.')
            : 'Paste one statement or several, each ending with a semicolon. Values in it are never kept.'} />
        {parsed !== undefined && parsed.unread > 0 ? <p>{plural(parsed.unread, 'line')} could not be read and will be left out.</p> : null}
        {record.error !== undefined ? <ErrorMessage error={record.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={record.pending} blocked={record.blocked} disabled={name.trim() === '' || text.trim() === ''}>Read the joins</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}
