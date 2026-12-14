'use client';

// D327: a session recorded in Chrome's Recorder, put into a browser connector. The recording is
// read here, in the person's own browser, and never sent: what they typed into the login's fields
// is replaced by the login's username or password and dropped, and each other value typed is shown
// for them to keep or change. They say what the steps are: signing in, or reading an object's
// records, with the table those are in and the column each field is read from. The connector's
// manifest is then a browser connector's, reached through the Silo Agent: its address the
// recording's, its login a username and a password where the steps type one.

import { useState, type FormEvent } from 'react';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FileField, FormActions, RadioGroup, SelectField, TextField } from '../../components/field.component.tsx';
import { convertRecording, fieldNameOf, withRecording, type ConvertedRecording, type ConvertedStep } from '../../utils/browserRecording.util.ts';
import { plural } from '../../utils/format.util.ts';
import styles from './connect.view.module.css';

type Doc = Record<string, unknown>;
type Purpose = 'sign_in' | 'read';
type Typed = 'value' | 'username' | 'password';

const FIELD = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

/** A step in plain words, as the person checks it. */
function sayStep(step: ConvertedStep): string {
  switch (step.do) {
    case 'goto': return `Open ${step.url ?? ''}`;
    case 'click': return step.text !== undefined ? `Click "${step.text}"` : `Click ${step.selector ?? ''}`;
    case 'fill': return `Type into ${step.selector ?? ''}`;
    case 'press': return `Press ${step.key ?? ''}`;
    case 'wait': return step.gone === true ? `Wait until ${step.selector ?? ''} has gone` : `Wait for ${step.selector ?? ''}`;
  }
}

const STEP_FAILED: Record<string, string> = {
  not_found: 'did not find its element', not_visible: 'found its element, but it never showed', disabled: 'found its element, but it stayed disabled',
  covered: 'found its element under another', not_editable: 'found an element that takes no typing', option_missing: 'found no such option in the list',
  not_checked: 'could not tick or clear the box', column_missing: 'found no column with that header', selector: 'has a selector that is not valid CSS',
  expectation: 'did not see what it expects', navigation: 'could not load the page', blocked: 'went to a page outside the connector\'s addresses',
  read_only: 'would have sent a form, which a read never does', login: 'was asked for the login again: it was not accepted',
  page_unchanged: 'clicked to the next page, but the records did not change', too_large: 'read a value over the limit', crashed: 'found the page crashed',
  timeout: 'was still waiting when the time ran out', not_a_frame: 'names a frame that is not one',
  no_window: 'waited for a window the page did not open', window_gone: 'found the first window gone', no_download: 'clicked, and no file came',
};

/** D327: where a browser connector's steps stopped, in plain words. */
export function sayBrowserFailure(f: { part: 'sign_in' | 'steps'; step: number; reason: string; status?: number | undefined }): string {
  const at = `${f.part === 'sign_in' ? 'Sign-in step' : 'Step'} ${f.step + 1}`;
  if (f.reason === 'http_status') return `${at}: the system answered with an error (HTTP ${f.status ?? ''}).`;
  return `${at} ${STEP_FAILED[f.reason] ?? 'failed'}.`;
}

export function RecordingDialog({ open, onClose, document: doc, onDone }: {
  open: boolean; onClose: () => void; document: Doc | undefined; onDone: (document: Doc) => void;
}) {
  const [recording, setRecording] = useState<ConvertedRecording | undefined>(undefined);
  const [base, setBase] = useState('');
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const [typed, setTyped] = useState<Record<number, Typed>>({});
  const [values, setValues] = useState<Record<number, string>>({});
  const [purpose, setPurpose] = useState<Purpose>('sign_in');
  const [object, setObject] = useState('');
  const [newObject, setNewObject] = useState('');
  const [table, setTable] = useState('table');
  const [headers, setHeaders] = useState<Record<string, string>>({});
  const [extra, setExtra] = useState('');
  const existingBase = (doc?.['protocol'] as { kind?: unknown } | undefined)?.kind === 'browser' ? String((doc?.['transport'] as { baseUrl?: unknown } | undefined)?.baseUrl ?? '') : '';
  const objects = existingBase !== '' && Array.isArray(doc?.['objects']) ? (doc['objects'] as Doc[]) : [];
  const chosen = objects.find((o) => o['name'] === object);
  const fields = chosen !== undefined && Array.isArray(chosen['fields']) ? (chosen['fields'] as { name: string; path?: string }[]).map((f) => f.path ?? f.name) : [];

  const read = async (files: File[]) => {
    setFailed(undefined);
    const file = files[0];
    if (file === undefined) return;
    try {
      const json: unknown = JSON.parse(await file.text());
      // The connection's address: the connector's, or the first page the recording opens.
      const first = (json as { steps?: { type?: unknown; url?: unknown }[] }).steps?.find((s) => s.type === 'navigate' && typeof s.url === 'string')?.url as string | undefined;
      let address = existingBase;
      if (address === '' && first !== undefined) address = new URL(first).origin;
      const converted = convertRecording(json, address === '' ? undefined : address);
      setBase(address);
      setRecording(converted);
      setTyped(Object.fromEntries(converted.guessed.map((g) => [g.index, g.as])));
      setValues(Object.fromEntries(converted.steps.flatMap((s, i) => (s.do === 'fill' && s.value !== undefined ? [[i, s.value]] : []))));
      setPurpose(converted.guessed.some((g) => g.as === 'password') ? 'sign_in' : 'read');
    } catch (e) {
      setRecording(undefined);
      setFailed(e instanceof Error ? e.message : 'It could not be read.');
    }
  };

  const columns = (): { field: string; header: string }[] => {
    if (chosen !== undefined) return fields.filter((f) => (headers[f] ?? '').trim() !== '').map((f) => ({ field: f, header: headers[f]!.trim() }));
    return extra.split(',').map((h) => h.trim()).filter(Boolean).map((h) => ({ field: fieldNameOf(h), header: h }));
  };
  const objectName = chosen !== undefined ? object : newObject.trim();
  const ready = recording !== undefined && base !== '' && (purpose === 'sign_in'
    || (FIELD.test(objectName) && table.trim() !== '' && columns().length > 0 && (chosen === undefined || columns().length === fields.length)));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (recording === undefined || !ready) return;
    const steps = recording.steps.map((s, i): Record<string, unknown> => {
      if (s.do !== 'fill') return { ...s };
      const as = typed[i] ?? 'value';
      return as === 'value' ? { do: 'fill', selector: s.selector, value: values[i] ?? '' } : { do: 'fill', selector: s.selector, login: as };
    });
    onDone(withRecording(doc, { baseUrl: base, steps, purpose, object: objectName, table: table.trim(), columns: columns() }));
    onClose();
  };

  return (
    <Dialog open={open} onClose={onClose} title="Start from a recording" size="lg"
      description="Record the session in Chrome (DevTools, Recorder), export it as JSON and choose it here. It is read in your browser and not sent anywhere; what you typed into the login's fields is dropped.">
      <form onSubmit={submit} className={styles.form}>
        <FileField label="Recording (JSON)" accept=".json,application/json" onFiles={(files) => void read(files)} />
        {failed !== undefined ? <Banner tone="warn">{failed}</Banner> : null}
        {recording !== undefined ? (
          <>
            {recording.notes.length > 0 ? <Banner tone="info" title="Left out">{recording.notes.join(' ')}</Banner> : null}
            {existingBase === '' ? (
              <TextField label="The system's address" required value={base} onChange={(e) => setBase(e.target.value)} placeholder="https://"
                hint="Its pages are reached through your Silo Agent, which must be allowed to reach this host." />
            ) : null}
            <ol className={styles.recordedSteps}>
              {recording.steps.map((s, i) => (
                <li key={i}>
                  <span>{sayStep(s)}</span>
                  {s.do === 'fill' ? (
                    <span className={styles.row}>
                      <SelectField label="What it types" hideLabel value={typed[i] ?? 'value'} onChange={(e) => setTyped({ ...typed, [i]: e.target.value as Typed })}
                        options={[{ value: 'value', label: 'This text' }, { value: 'username', label: 'The login\'s user name' }, { value: 'password', label: 'The login\'s password' }]} />
                      {(typed[i] ?? 'value') === 'value' ? (
                        <TextField label="Text" hideLabel value={values[i] ?? ''} onChange={(e) => setValues({ ...values, [i]: e.target.value })} />
                      ) : null}
                    </span>
                  ) : null}
                </li>
              ))}
            </ol>
            <RadioGroup name="recording-purpose" label="These steps" value={purpose} onChange={setPurpose} options={[
              { value: 'sign_in', label: 'Sign in', hint: 'Run before every read and write. They replace the connector\'s sign-in steps.' },
              { value: 'read', label: 'Open the page an object\'s records are on', hint: 'Then the records are read from a table on it.' },
            ]} />
            {purpose === 'read' ? (
              <>
                <SelectField label="Object" value={object} onChange={(e) => setObject(e.target.value)} placeholder="A new object"
                  options={objects.map((o) => ({ value: String(o['name']), label: String(o['name']) }))} />
                {chosen === undefined ? <TextField label="New object's name" required value={newObject} onChange={(e) => setNewObject(e.target.value)} placeholder="orders" /> : null}
                <TextField label="The table" required value={table} onChange={(e) => setTable(e.target.value)} hint="Its CSS selector, as #orders, or table for the page's first." />
                {chosen !== undefined ? fields.map((f) => (
                  <TextField key={f} label={`Column for ${f}`} required value={headers[f] ?? ''} onChange={(e) => setHeaders({ ...headers, [f]: e.target.value })}
                    placeholder="Its header, or #2 for the second column" />
                )) : (
                  <TextField label="Columns" required value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="Order No, Customer, Total"
                    hint={`Their headers, as the page shows them, split by commas; the first identifies a record.${columns().length > 0 ? ` Fields: ${columns().map((c) => c.field).join(', ')}.` : ''}`} />
                )}
              </>
            ) : null}
            <p className={styles.muted}>{plural(recording.steps.length, 'step')} from "{recording.title}".</p>
          </>
        ) : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!ready}>Put it in the manifest</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}
