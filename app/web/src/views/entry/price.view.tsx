'use client';

// Business's choices and its price (D301), the same on creating an organisation and on the billing
// page: the connected systems and each person's tokens and simulations a month as three fields in
// a row, and the price as a short itemised table, each line its quantity times its unit price,
// figures in mono and right-aligned, the total under a rule with VAT said beside it. The pricing
// is plans.view.ts's, which tests/plans.test.ts holds to the server's.

import { useId } from 'react';
import { SelectField, TextField } from '../../components/field.component.tsx';
import { BUSINESS, count, money, priceOf, seatDiscountPercent, type Selection, type Term } from './plans.view.ts';
import styles from './price.view.module.css';

/** The systems field's text as a number of systems, when it is one Business sells. */
export function systemsOf(text: string): number | undefined {
  const n = Number.parseInt(text, 10);
  return String(n) === text.trim() && n >= BUSINESS.systemsMin && n <= BUSINESS.systemsMax ? n : undefined;
}

export interface AllowanceChoice { systems: string; tokensPerSeat: number; simulationsPerSeat: number }

/** The three things Business chooses, in one row. */
export function AllowanceFields({ value, onChange }: { value: AllowanceChoice; onChange: (next: AllowanceChoice) => void }) {
  const systemsBad = value.systems !== '' && systemsOf(value.systems) === undefined;
  return (
    <div className={styles.fields}>
      <TextField label="Connected systems" type="number" min={BUSINESS.systemsMin} max={BUSINESS.systemsMax} aria-required value={value.systems}
        hint={systemsBad ? undefined : `${BUSINESS.systemsMin} to ${BUSINESS.systemsMax}`}
        error={systemsBad ? `${BUSINESS.systemsMin} to ${BUSINESS.systemsMax}` : undefined}
        onChange={(e) => onChange({ ...value, systems: e.target.value })} />
      <SelectField label="Tokens a person" hint="Each month" value={String(value.tokensPerSeat)}
        onChange={(e) => onChange({ ...value, tokensPerSeat: Number(e.target.value) })}
        options={BUSINESS.tokenChoices.map((n) => ({ value: String(n), label: count(n) }))} />
      <SelectField label="Simulations a person" hint="Each month" value={String(value.simulationsPerSeat)}
        onChange={(e) => onChange({ ...value, simulationsPerSeat: Number(e.target.value) })}
        options={BUSINESS.simulationChoices.map((n) => ({ value: String(n), label: n === 0 ? 'None' : count(n) }))} />
    </div>
  );
}

/** What a selection costs over its term, item by item, before VAT. */
export function PriceBreakdown({ selection, term, title = 'Price' }: { selection: Selection; term: Term; title?: string }) {
  const id = useId();
  const price = priceOf(selection, term);
  const per = price.interval === 'year' ? 'a year' : 'a month';
  const off = seatDiscountPercent(selection.seats);
  const detail: Record<string, string | undefined> = {
    seats: [term === 'annual' ? `Two months free and ${BUSINESS.annualSeatDiscountPercent}% off` : undefined, off > 0 ? `${off}% off for ${count(selection.seats)} seats` : undefined]
      .filter(Boolean).join(', then ') || undefined,
    tokens: `${count(selection.tokensPerSeat)} a person, in hundreds`,
    simulations: `${count(selection.simulationsPerSeat)} a person`,
    systems: undefined,
  };
  const names: Record<string, string> = { seats: 'Seats', tokens: 'Tokens', simulations: 'Simulations', systems: 'Connected systems' };
  return (
    <section className={styles.price} aria-labelledby={id}>
      <h2 id={id} className={styles.title}>{title}</h2>
      <table className={styles.table}>
        <caption className="visually-hidden">{`What it costs ${per}, before VAT`}</caption>
        <thead className="visually-hidden">
          <tr><th scope="col">Item</th><th scope="col">Quantity and price each</th><th scope="col">Cost</th></tr>
        </thead>
        <tbody>
          {price.lines.filter((l) => l.quantity > 0).map((l) => (
            <tr key={l.item}>
              <th scope="row" className={styles.item}>
                {names[l.item]}
                {detail[l.item] !== undefined ? <span className={styles.detail}>{detail[l.item]}</span> : null}
              </th>
              <td className={styles.each}>{count(l.quantity)} × {money(l.unitMinor)}</td>
              <td className={styles.amount}>{money(l.totalMinor)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" className={styles.item}>{`Total ${per}`}</th>
            <td />
            <td className={[styles.amount, styles.total].join(' ')}>{money(price.totalMinor)}<span className={styles.vat}> + VAT</span></td>
          </tr>
        </tfoot>
      </table>
    </section>
  );
}
