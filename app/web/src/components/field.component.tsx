'use client';

// Form fields: each with a visible label, an optional hint, and its error under it, tied to the
// control (aria-describedby, aria-invalid) so a screen reader hears all three. A field's error
// can come straight from the gateway: the issue it named for that field (body.name).

import { useId, useRef, useState, type InputHTMLAttributes, type ReactNode, type Ref, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { isApiError } from '../api/client.api.ts';
import type { Blocked } from '../data/query.data.ts';
import styles from './field.component.module.css';
import { formatBytes } from '../utils/format.util.ts';
import { Icon } from './icon.component.tsx';

/** The gateway's message for one field of a failed write, if it named that field. */
export function fieldError(error: unknown, field: string): string | undefined {
  return isApiError(error) ? error.issueFor(field)?.message : undefined;
}

interface Frame {
  label: ReactNode;
  hint?: ReactNode | undefined;
  error?: string | undefined;
  required?: boolean | undefined;
  /** The label is for assistive technology only (a search box with its own placeholder). */
  hideLabel?: boolean | undefined;
  className?: string | undefined;
}

function useFrame(error: string | undefined, hint: ReactNode | undefined) {
  const id = useId();
  const hintId = hint !== undefined ? `${id}-hint` : undefined;
  const errorId = error !== undefined ? `${id}-error` : undefined;
  return { id, hintId, errorId, describedBy: [hintId, errorId].filter(Boolean).join(' ') || undefined };
}

function Wrap({ id, label, hint, hintId, error, errorId, required, hideLabel, className, children }: Frame & { id: string; hintId: string | undefined; errorId: string | undefined; children: ReactNode }) {
  return (
    <div className={[styles.field, className ?? ''].filter(Boolean).join(' ')}>
      <span className={hideLabel ? 'visually-hidden' : styles.labelRow}>
        <label htmlFor={id} className={styles.label}>{label}</label>
        {required && hideLabel !== true ? <span className={styles.required} aria-hidden="true">*</span> : null}
      </span>
      {children}
      {hint !== undefined ? <span id={hintId} className={styles.hint}>{hint}</span> : null}
      {error !== undefined ? <span id={errorId} className={styles.error}>{error}</span> : null}
    </div>
  );
}

export function TextField({ label, hint, error, required, hideLabel, className, ...input }: Frame & Omit<InputHTMLAttributes<HTMLInputElement>, 'className'>) {
  const f = useFrame(error, hint);
  return (
    <Wrap id={f.id} label={label} hint={hint} hintId={f.hintId} error={error} errorId={f.errorId} required={required} hideLabel={hideLabel} className={className}>
      <input {...input} id={f.id} required={required} aria-invalid={error !== undefined || undefined} aria-describedby={f.describedBy} className={styles.input} />
    </Wrap>
  );
}

export function TextArea({ label, hint, error, required, hideLabel, className, ...input }: Frame & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'className'>) {
  const f = useFrame(error, hint);
  return (
    <Wrap id={f.id} label={label} hint={hint} hintId={f.hintId} error={error} errorId={f.errorId} required={required} hideLabel={hideLabel} className={className}>
      <textarea {...input} id={f.id} required={required} aria-invalid={error !== undefined || undefined} aria-describedby={f.describedBy} className={styles.textarea} />
    </Wrap>
  );
}

/**
 * Files chosen or dropped: the browser's own file input (so keyboard, screen readers and forms
 * treat it as they always do), drawn as the app's controls: a drop area with a button that opens
 * the picker, and the files chosen named under it with their sizes. A form reads the input as
 * before (its ref); clearFiles empties it and the names together.
 */
export function FileField({ label, hint, error, required, className, inputRef, multiple, accept, onFiles }: Frame & {
  inputRef?: Ref<HTMLInputElement> | undefined;
  multiple?: boolean | undefined;
  accept?: string | undefined;
  onFiles?: ((files: File[]) => void) | undefined;
}) {
  const f = useFrame(error, hint);
  const own = useRef<HTMLInputElement | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [over, setOver] = useState(false);
  const attach = (node: HTMLInputElement | null) => {
    own.current = node;
    if (typeof inputRef === 'function') inputRef(node);
    else if (inputRef !== undefined && inputRef !== null) (inputRef as { current: HTMLInputElement | null }).current = node;
  };
  const took = () => {
    const chosen = [...(own.current?.files ?? [])];
    setFiles(chosen);
    onFiles?.(chosen);
  };
  return (
    <Wrap id={f.id} label={label} hint={hint} hintId={f.hintId} error={error} errorId={f.errorId} required={required} className={className}>
      <div className={[styles.drop, over ? styles.dropOver : ''].filter(Boolean).join(' ')}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          const input = own.current;
          if (input === null || e.dataTransfer.files.length === 0) return;
          const dropped = new DataTransfer();
          for (const file of multiple === true ? [...e.dataTransfer.files] : [...e.dataTransfer.files].slice(0, 1)) dropped.items.add(file);
          input.files = dropped.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }}>
        <input ref={attach} id={f.id} type="file" multiple={multiple} accept={accept} required={required} className={`visually-hidden ${styles.fileInput}`}
          aria-invalid={error !== undefined || undefined} aria-describedby={f.describedBy} onChange={took} />
        <Icon name="upload" size={16} className={styles.dropIcon} />
        <span className={styles.dropText}>{multiple === true ? 'Drop files here, or' : 'Drop a file here, or'}</span>
        {/* The picker for a pointer; the input itself is the keyboard's (focused, Space or Enter opens it). */}
        <button type="button" tabIndex={-1} aria-hidden="true" className={styles.dropButton} onClick={() => own.current?.click()}>
          {multiple === true ? 'Choose files' : 'Choose a file'}
        </button>
      </div>
      {files.length > 0 ? (
        <ul className={styles.chosen} aria-label="Chosen">
          {files.map((file, i) => <li key={`${file.name}${i}`}><span className={styles.mono}>{file.name}</span> <span className={styles.hint}>{formatBytes(file.size)}</span></li>)}
        </ul>
      ) : null}
    </Wrap>
  );
}

/** Empties a file field: its input, and the names it shows. */
export function clearFiles(input: HTMLInputElement | null): void {
  if (input === null) return;
  input.value = '';
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

export interface Option { value: string; label: string; disabled?: boolean }

export function SelectField({ label, hint, error, required, hideLabel, className, options, placeholder, ...select }: Frame & Omit<SelectHTMLAttributes<HTMLSelectElement>, 'className'> & {
  options: readonly Option[];
  placeholder?: string | undefined;
}) {
  const f = useFrame(error, hint);
  return (
    <Wrap id={f.id} label={label} hint={hint} hintId={f.hintId} error={error} errorId={f.errorId} required={required} hideLabel={hideLabel} className={className}>
      <span className={styles.selectWrap}>
        <select {...select} id={f.id} required={required} aria-invalid={error !== undefined || undefined} aria-describedby={f.describedBy} className={styles.select}>
          {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
          {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
        </select>
        <Icon name="chevronDown" size={16} className={styles.selectChevron} />
      </span>
    </Wrap>
  );
}

export function Checkbox({ label, hint, error, className, ...input }: Omit<Frame, 'hideLabel' | 'required'> & Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'className'>) {
  const f = useFrame(error, hint);
  return (
    <div className={[styles.check, className ?? ''].filter(Boolean).join(' ')}>
      <input {...input} type="checkbox" id={f.id} aria-invalid={error !== undefined || undefined} aria-describedby={f.describedBy} className={styles.checkbox} />
      <div className={styles.checkText}>
        <label htmlFor={f.id}>{label}</label>
        {hint !== undefined ? <span id={f.hintId} className={styles.hint}>{hint}</span> : null}
        {error !== undefined ? <span id={f.errorId} className={styles.error}>{error}</span> : null}
      </div>
    </div>
  );
}

/** An on/off setting that takes effect when changed (a switch), as opposed to a checkbox in a form. */
export function Switch({ label, hint, checked, onChange, disabled, blocked: why }: {
  label: ReactNode;
  hint?: ReactNode | undefined;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean | undefined;
  blocked?: Blocked | string | undefined;
}) {
  const id = useId();
  const blocked = typeof why === 'string' ? why : why?.message;
  const inert = disabled === true || blocked !== undefined;
  return (
    <div className={styles.switchRow}>
      <div className={styles.checkText}>
        <span id={`${id}-label`} className={styles.label}>{label}</span>
        {hint !== undefined ? <span id={`${id}-hint`} className={styles.hint}>{hint}</span> : null}
        {blocked !== undefined ? <span id={`${id}-blocked`} className={styles.hint}>{blocked}</span> : null}
      </div>
      <button type="button" role="switch" aria-checked={checked} aria-labelledby={`${id}-label`}
        aria-describedby={[hint !== undefined ? `${id}-hint` : '', blocked !== undefined ? `${id}-blocked` : ''].filter(Boolean).join(' ') || undefined}
        aria-disabled={inert || undefined} className={styles.switch} onClick={() => {
          if (!inert) onChange(!checked);
        }}>
        <span className={styles.thumb} />
      </button>
    </div>
  );
}

export function RadioGroup<V extends string>({ label, hint, value, onChange, options, name }: {
  label: ReactNode;
  hint?: ReactNode | undefined;
  value: V;
  onChange: (value: V) => void;
  options: readonly { value: V; label: ReactNode; hint?: ReactNode; disabled?: boolean }[];
  name: string;
}) {
  const id = useId();
  return (
    <fieldset className={styles.fieldset} aria-describedby={hint !== undefined ? `${id}-hint` : undefined}>
      <legend className={styles.label}>{label}</legend>
      {hint !== undefined ? <span id={`${id}-hint`} className={styles.hint}>{hint}</span> : null}
      {options.map((o) => (
        <div key={o.value} className={styles.check}>
          <input type="radio" id={`${id}-${o.value}`} name={name} value={o.value} checked={value === o.value} disabled={o.disabled}
            onChange={() => onChange(o.value)} className={styles.checkbox} />
          <div className={styles.checkText}>
            <label htmlFor={`${id}-${o.value}`}>{o.label}</label>
            {o.hint !== undefined ? <span className={styles.hint}>{o.hint}</span> : null}
          </div>
        </div>
      ))}
    </fieldset>
  );
}

/**
 * A choice among two to four short options, drawn as one joined control (Monthly | Annually):
 * radio buttons underneath, so arrow keys move between the options and a screen reader hears one
 * group with its label.
 */
export function Segmented<V extends string>({ label, hint, value, onChange, options, name }: {
  label: ReactNode;
  hint?: ReactNode | undefined;
  value: V;
  onChange: (value: V) => void;
  options: readonly { value: V; label: string }[];
  name: string;
}) {
  const id = useId();
  return (
    <fieldset className={styles.segmented} aria-describedby={hint !== undefined ? `${id}-hint` : undefined}>
      <legend className={styles.label}>{label}</legend>
      <div className={styles.segments}>
        {options.map((o) => (
          <span key={o.value} className={styles.segment}>
            <input type="radio" id={`${id}-${o.value}`} name={name} value={o.value} checked={value === o.value}
              onChange={() => onChange(o.value)} className={styles.segmentInput} />
            <label htmlFor={`${id}-${o.value}`} className={styles.segmentLabel}>{o.label}</label>
          </span>
        ))}
      </div>
      {hint !== undefined ? <span id={`${id}-hint`} className={styles.hint}>{hint}</span> : null}
    </fieldset>
  );
}

/** The row of buttons at the foot of a form. */
export function FormActions({ children }: { children: ReactNode }) {
  return <div className={styles.actions}>{children}</div>;
}
