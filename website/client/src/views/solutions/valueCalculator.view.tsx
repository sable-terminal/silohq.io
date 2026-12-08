'use client';

// Can the investment be justified? The customer's own estimates, worked into illustrative annual value beside their
// contract. Every figure is theirs; the page says plainly that the result is hypothetical.

import { useId, useState } from 'react';
import { pounds, valueOf, WORKING_WEEKS, type ValueInputs } from '../../utils/value.util.ts';
import p from '../shared/page.view.module.css';
import s from './valueCalculator.view.module.css';

const FIELDS: readonly { key: keyof ValueInputs; label: string; unit: 'pounds' | 'number' }[] = [
  { key: 'contract', label: 'Your annual Silo contract', unit: 'pounds' },
  { key: 'hoursSavedPerWeek', label: 'Hours saved across the organisation each week', unit: 'number' },
  { key: 'hourlyCost', label: 'Fully loaded cost of an hour of staff time', unit: 'pounds' },
  { key: 'incidentsAvoided', label: 'Operational incidents avoided each year', unit: 'number' },
  { key: 'costPerIncident', label: 'Average cost of an incident', unit: 'pounds' },
  { key: 'otherSavings', label: 'Other savings each year', unit: 'pounds' },
];

export function ValueCalculator() {
  const id = useId();
  const [values, setValues] = useState<ValueInputs>({ contract: 30_000, hoursSavedPerWeek: 40, hourlyCost: 40, incidentsAvoided: 4, costPerIncident: 10_000, otherSavings: 20_000 });
  const out = valueOf(values);
  return (
    <section className={p.section} aria-labelledby={`${id}-title`}>
      <div className={p.container}>
        <h2 id={`${id}-title`} className={s.title}>Can the investment be justified?</h2>
        <p className={s.lead}>Put in your own estimates. The figures below are worked out from them, as you type.</p>
        <div className={s.layout}>
          <form className={s.inputs} onSubmit={(e) => e.preventDefault()} aria-label="Your estimates">
            {FIELDS.map((f) => (
              <div key={f.key} className={s.field}>
                <label htmlFor={`${id}-${f.key}`} className={s.label}>{f.label}</label>
                <div className={s.inputWrap}>
                  {f.unit === 'pounds' ? <span className={s.prefix} aria-hidden="true">£</span> : null}
                  <input id={`${id}-${f.key}`} className={s.input} type="number" inputMode="decimal" min={0} step="any"
                    value={Number.isFinite(values[f.key]) ? values[f.key] : ''} onChange={(e) => setValues({ ...values, [f.key]: e.target.value === '' ? 0 : Number(e.target.value) })} />
                </div>
              </div>
            ))}
          </form>
          <div className={s.results} role="status" aria-live="polite">
            <p className={s.resultLabel}>Potential annual business value</p>
            <p className={s.big}>{pounds(out.total)}</p>
            <dl className={s.parts}>
              <dt>Productivity value</dt><dd>{pounds(out.productivity)}</dd>
              <dt>Avoided disruption</dt><dd>{pounds(out.avoided)}</dd>
              <dt>Other savings</dt><dd>{pounds(out.other)}</dd>
              <dt>Annual Silo contract</dt><dd>{pounds(values.contract)}</dd>
            </dl>
            <div className={s.pair}>
              <div><p className={s.resultLabel}>Value to contract</p><p className={s.mid}>{out.ratio === null ? '—' : `${out.ratio.toLocaleString('en-GB')}×`}</p></div>
              <div><p className={s.resultLabel}>Value above the contract</p><p className={s.mid}>{pounds(out.aboveContract)}</p></div>
            </div>
          </div>
        </div>
        <p className={s.note}>
          Hypothetical estimates, not demonstrated returns. Excludes implementation costs and assumes benefits do not overlap.
          Productivity gains are not necessarily cash savings. Hours saved are counted over {WORKING_WEEKS} working weeks a year.
        </p>
      </div>
    </section>
  );
}
