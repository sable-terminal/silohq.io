'use client';

// A connection's settings as its connector declares them (a tenant, a region): on its Settings tab, and asked for in the
// guided steps when one it needs is not set. A setting nothing in the connector reads is never listed (the server leaves it out).

import { useState, type FormEvent } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Button } from '../../components/button.component.tsx';
import { fieldError, FormActions, TextField } from '../../components/field.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation } from '../../data/query.data.ts';
import type { Connection } from './words.view.ts';
import styles from './connect.view.module.css';

type Setup = Output<'getConnectorSetup'>;

export function SettingsForm({ connection, setup }: { connection: Connection; setup: Setup }) {
  const say = useToast();
  const save = useMutation('setConnectionParameters', { invalidates: ['listConnections', 'getConnection', 'getBuild'] });
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(setup.params.map((p) => [p.name, connection.parameters[p.name] ?? ''])));
  if (setup.params.length === 0) return null;
  const changed = setup.params.some((p) => (values[p.name] ?? '') !== (connection.parameters[p.name] ?? ''));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const parameters = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v !== ''));
    const r = await save.run({ params: { connectionId: connection.id }, body: { parameters, version: connection.version } });
    if (r.ok) say('Settings saved: test it again to check they work');
  };
  return (
    <Section title="Settings" description="As its connector declares them. Changing them takes effect on the next request.">
      <form onSubmit={submit} className={styles.form}>
        {setup.params.map((p) => (
          <TextField key={p.name} label={p.label} required={p.required} value={values[p.name] ?? ''} pattern={p.pattern ?? undefined}
            onChange={(e) => setValues({ ...values, [p.name]: e.target.value })} error={fieldError(save.error, `parameters.${p.name}`)} />
        ))}
        {save.error !== undefined ? <ErrorMessage error={save.error} /> : null}
        <FormActions>
          <Button type="submit" pending={save.pending} blocked={save.blocked} disabled={!changed}>Save settings</Button>
        </FormActions>
      </form>
    </Section>
  );
}
