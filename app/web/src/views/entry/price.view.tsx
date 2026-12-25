'use client';

// A plan's price (ENG-744), the same on creating an organisation and on the billing page: the plan, a user for a year,
// times the users, figures in mono and right-aligned, the total under a rule with VAT said beside it. The pricing is
// plans.view.ts's, which tests/plans.test.ts holds to the server's.

import { useId } from 'react';
import { count, money, PLANS, priceOf, type PlanId } from './plans.view.ts';
import styles from './price.view.module.css';

/** What a plan costs for this many users, for the year, before VAT. */
export function PriceBreakdown({ plan, seats, title = 'Price' }: { plan: PlanId; seats: number; title?: string }) {
  const id = useId();
  const price = priceOf(plan, seats);
  return (
    <section className={styles.price} aria-labelledby={id}>
      <h2 id={id} className={styles.title}>{title}</h2>
      <table className={styles.table}>
        <caption className="visually-hidden">What it costs a year, before VAT</caption>
        <thead className="visually-hidden">
          <tr><th scope="col">Item</th><th scope="col">Users and price each</th><th scope="col">Cost</th></tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row" className={styles.item}>
              {`${PLANS[plan].name}, a user for a year`}
              <span className={styles.detail}>{`${money(price.perUserMonthMinor)} per user a month, paid yearly`}</span>
            </th>
            <td className={styles.each}>{count(seats)} × {money(price.perUserYearMinor)}</td>
            <td className={styles.amount}>{money(price.totalMinor)}</td>
          </tr>
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" className={styles.item}>Total a year</th>
            <td />
            <td className={[styles.amount, styles.total].join(' ')}>{money(price.totalMinor)}<span className={styles.vat}> + VAT</span></td>
          </tr>
        </tfoot>
      </table>
    </section>
  );
}
