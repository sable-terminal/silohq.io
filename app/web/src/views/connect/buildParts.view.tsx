'use client';

// What the connector builder's build page and its by-hand editor share: records read in a try
// or a preview, shown as a table (to the person only, kept nowhere); and the credentials a
// connection being built is given, as its connector's sign-in declares them: sealed fields, or
// a sign-in at the provider that brings the person back to where they started.

import { useMemo, useState } from 'react';
import { Button } from '../../components/button.component.tsx';
import { FormActions, TextField } from '../../components/field.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation } from '../../data/query.data.ts';
import { goToSignIn } from '../../utils/signInReturn.util.ts';
import styles from './connect.view.module.css';

/** Rows read in a try or a preview, as a table: shown to the person only. */
export function Rows({ rows, label }: { rows: readonly Record<string, unknown>[]; label: string }) {
  const keys = useMemo(() => [...new Set(rows.flatMap((r) => Object.keys(r)))].slice(0, 12), [rows]);
  if (rows.length === 0) return <p className={styles.muted}>No rows came back.</p>;
  return (
    <DataTable label={label} rows={rows.map((r, i) => ({ i, r }))} rowKey={(x) => String(x.i)} dense columns={keys.map((k, n) => ({
      id: k, header: k, primary: n === 0, cell: (x: { r: Record<string, unknown> }) => {
        const v = x.r[k];
        return <span className={styles.mono}>{v === null || v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v)}</span>;
      },
    }))} />
  );
}

/** A sandbox's credentials, as its manifest's auth declares them: sealed, never shown again; or (D364) a sign-in at the provider. */
export function SandboxSecrets({ connectionId, fields, strategy, provider }: {
  connectionId: string; fields: readonly { name: string; kind: string; label: string }[]; strategy: string; provider: string;
}) {
  const say = useToast();
  const save = useMutation('setBuildSecrets', { invalidates: ['getOAuthReadiness', 'getBuild'] });
  const oauth = useMutation('startOAuthFlow');
  const [values, setValues] = useState<Record<string, string>>({});
  const given = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== ''));
  if (strategy === 'oauth2_code' || strategy === 'oauth2_code_pkce') {
    return (
      <div className={styles.next}>
        <p className={styles.muted}>You are sent to {provider} to allow access, then brought back. Silo keeps the token it is given, sealed.</p>
        <Button variant="primary" icon="external" pending={oauth.pending} blocked={oauth.blocked} onClick={async () => {
          const r = await oauth.run({ body: { connectionId } });
          if (r.ok) goToSignIn(r.data.authorisationUrl);
        }}>Sign in to {provider}</Button>
        {oauth.error !== undefined ? <ErrorMessage error={oauth.error} /> : null}
      </div>
    );
  }
  if (fields.length === 0) return <p className={styles.muted}>Its manifest declares no credentials.</p>;
  return (
    <form className={styles.form} autoComplete="off" onSubmit={async (event) => {
      event.preventDefault();
      const r = await save.run({ params: { connectionId }, body: { values: given } });
      if (r.ok) {
        setValues({});
        say('Credentials sealed: Silo never shows them again');
      }
    }}>
      {fields.map((f) => {
        const last = save.data?.fields.find((x) => x.name === f.name)?.lastFour;
        return <TextField key={f.name} label={f.label} type={f.kind === 'secret' ? 'password' : 'text'} autoComplete={f.kind === 'secret' ? 'new-password' : 'off'}
          value={values[f.name] ?? ''} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} hint={last != null ? `Sealed; ends ${last}` : undefined} />;
      })}
      {save.error !== undefined ? <ErrorMessage error={save.error} /> : null}
      <FormActions><Button type="submit" pending={save.pending} blocked={save.blocked} disabled={Object.keys(given).length === 0}>Save credentials</Button></FormActions>
    </form>
  );
}

