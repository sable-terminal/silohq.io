// A database's alias functions in the Data Silo (ENG-694; Tommy, 22 December 2026, D-15). Whoever may write the
// database makes one here: a name, its parameters, and a body of one call of the engine's functions, such as
// round(x * 1.2, 2). Silo makes it for them (the engine makes functions only for its administrator), reading the body
// and writing it again, and refuses in plain words what a body may not hold. Whoever may read the database calls it.
import { useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Button } from '../../components/button.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField, TextArea, TextField } from '../../components/field.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { EmptyNote, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation } from '../../data/query.data.ts';
import styles from './siloes.view.module.css';

type Detail = Output<'readDataSiloDatabase'>;
type Fn = Detail['functions'][number];
type ParameterType = Fn['parameters'][number]['type'];

const TYPES: readonly { value: ParameterType; label: string }[] = [
  { value: 'string', label: 'Text' }, { value: 'integer', label: 'Whole number' }, { value: 'decimal', label: 'Decimal' }, { value: 'double', label: 'Number' },
  { value: 'boolean', label: 'True or false' }, { value: 'date', label: 'Date' }, { value: 'timestamp', label: 'Date and time' },
];
const TYPE_WORDS = new Map(TYPES.map((t) => [t.value, t.label.toLowerCase()]));

export function Functions({ detail }: { detail: Detail }) {
  const [making, setMaking] = useState(false);
  const [removing, setRemoving] = useState<Fn | undefined>(undefined);
  const remove = useMutation('removeDataSiloFunction', { invalidates: ['readDataSiloDatabase'] });
  const canWrite = detail.database.myAccess === 'write';
  if (detail.database.myAccess === null) return null;
  return (
    <Section title="Functions" description="Functions of your own, made from one expression. Whoever may read the database can call them in SQL."
      actions={canWrite ? <Button onClick={() => setMaking(true)}>Make a function</Button> : null}>
      {detail.functions.length === 0 ? <EmptyNote>{canWrite ? 'None yet. Make one to reuse a calculation, such as adding tax: round(x * 1.2, 2).' : 'None yet.'}</EmptyNote> : (
        <DataTable label="Functions" dense rows={detail.functions} rowKey={(f) => f.id} columns={[
          { id: 'name', header: 'Function', primary: true, cell: (f) => <span className={styles.mono}>{f.name}({f.parameters.map((p) => p.name).join(', ')})</span> },
          { id: 'takes', header: 'Takes', cell: (f) => (f.parameters.length === 0 ? 'Nothing' : f.parameters.map((p) => `${p.name}: ${TYPE_WORDS.get(p.type) ?? p.type}`).join(', ')) },
          { id: 'body', header: 'Body', cell: (f) => <span className={styles.mono}>{f.body}</span> },
          ...(canWrite ? [{ id: 'remove', header: <span className="visually-hidden">Remove</span>, align: 'end' as const, cell: (f: Fn) => (
            <Button size="sm" variant="ghost" onClick={() => setRemoving(f)}>Remove</Button>
          ) }] : []),
        ]} />
      )}
      {making ? <MakeFunction detail={detail} onClose={() => setMaking(false)} /> : null}
      <ConfirmDialog open={removing !== undefined} onClose={() => setRemoving(undefined)} title={`Remove ${removing?.name ?? 'the function'}?`} confirmLabel="Remove" tone="danger"
        done={removing === undefined ? undefined : `Removed ${removing.name}`}
        onConfirm={async () => {
          const r = await remove.run({ params: { databaseId: detail.database.id, functionId: removing!.id } });
          return r.ok ? { ok: true } : { ok: false, error: r.error };
        }}>
        SQL that calls it will stop working until it is made again.
      </ConfirmDialog>
    </Section>
  );
}

function MakeFunction({ detail, onClose }: { detail: Detail; onClose: () => void }) {
  const say = useToast();
  const make = useMutation('createDataSiloFunction', { invalidates: ['readDataSiloDatabase'] });
  const [name, setName] = useState('');
  const [parameters, setParameters] = useState<{ name: string; type: ParameterType }[]>([{ name: 'x', type: 'decimal' }]);
  const [body, setBody] = useState('');
  const valid = /^[a-z][a-z0-9_]{0,63}$/.test(name) && body.trim() !== '' && parameters.every((p) => /^[a-z][a-z0-9_]{0,63}$/.test(p.name));
  const set = (i: number, change: Partial<{ name: string; type: ParameterType }>) => setParameters((now) => now.map((p, j) => (j === i ? { ...p, ...change } : p)));
  return (
    <Dialog open title={`Make a function in ${detail.database.name}`} onClose={onClose}>
      <form className={styles.stack} onSubmit={async (e) => {
        e.preventDefault();
        if (!valid) return;
        const r = await make.run({ params: { databaseId: detail.database.id }, body: { name, parameters, body: body.trim() } });
        if (r.ok) {
          onClose();
          say(`Made ${r.data.name}: call it in SQL as ${r.data.name}(…)`);
        }
      }}>
        <TextField label="Name" value={name} required onChange={(e) => setName(e.target.value.toLowerCase())} hint="A lower-case letter, then letters, digits and underscores, such as add_tax." />
        <fieldset className={styles.stackTight}>
          <legend>What it takes</legend>
          {parameters.map((p, i) => (
            // A parameter's place is its identity while it is being written.
            <div key={i} className={styles.row}>
              <TextField label={`Parameter ${i + 1}`} value={p.name} onChange={(e) => set(i, { name: e.target.value.toLowerCase() })} />
              <SelectField label={`Type of parameter ${i + 1}`} value={p.type} onChange={(e) => set(i, { type: e.target.value as ParameterType })} options={TYPES} />
              <Button variant="ghost" size="sm" onClick={() => setParameters((now) => now.filter((_, j) => j !== i))}>Take it out</Button>
            </div>
          ))}
          {parameters.length < 10 ? <div><Button size="sm" onClick={() => setParameters((now) => [...now, { name: '', type: 'string' }])}>Add a parameter</Button></div> : null}
        </fieldset>
        <TextArea label="Body" value={body} required rows={3} onChange={(e) => setBody(e.target.value)}
          hint="One call of a function, using the parameters above: round(x * 1.2, 2), or if(x > 100, 'large', 'small'). It reads no table." />
        {make.error !== undefined ? <ErrorMessage error={make.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={make.pending} disabled={!valid}>Make it</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}
