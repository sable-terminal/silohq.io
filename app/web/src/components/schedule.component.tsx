'use client';

// When something runs again, chosen by name (every hour, every day at 06:00); a schedule no preset
// names is written as cron writes it, and only then is the cron field shown. Times are in the
// organisation's time zone; the server checks the schedule and how often it may run.

import { useState } from 'react';
import { SelectField, TextField } from './field.component.tsx';
import styles from './field.component.module.css';

export interface SchedulePreset { value: string; label: string }

export function ScheduleField({ label, value, presets, onChange, minimum }: {
  label: string; value: string; presets: readonly SchedulePreset[]; onChange: (cron: string) => void;
  /** How often it may run at most, said where a schedule is written out. */
  minimum?: string | undefined;
}) {
  const [custom, setCustom] = useState(!presets.some((p) => p.value === value));
  return (
    <>
      <SelectField label={label} value={custom ? 'custom' : value}
        onChange={(e) => {
          if (e.target.value === 'custom') setCustom(true);
          else {
            setCustom(false);
            onChange(e.target.value);
          }
        }} options={[...presets, { value: 'custom', label: 'Another time…' }]} />
      {custom ? (
        <TextField label="Schedule" className={styles.mono} value={value} maxLength={200} onChange={(e) => onChange(e.target.value)}
          hint={`As cron writes it, in your organisation's time zone: minute, hour, day of month, month, day of week, such as 30 7 * * 1-5 for weekdays at 07:30.${minimum === undefined ? '' : ` ${minimum}`}`} />
      ) : null}
    </>
  );
}
