'use client';

// An organisation not yet paid for (ENG-773): a self-serve sign-up whose checkout was never finished, or whose pilot by
// card is still unpaid. Its writes are refused, bar paying, until billing records the payment, so the workspace is not
// opened on it: every page but the billing page shows one screen saying so, with the way to pay for whoever may (and a
// word for anyone else, such as the person who asked for it, invited before it was paid for). The billing page opens on
// its own, without the workspace around it, so nothing there writes before the payment either. Once the payment is
// recorded the standing changes, and Silo opens.

import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { Button, LinkButton } from '../components/button.component.tsx';
import { Loading } from '../components/states.component.tsx';
import { useQuery } from '../data/query.data.ts';
import { useWorkspace } from './context.shell.tsx';
import styles from './workspace.shell.module.css';
import own from './paymentGate.shell.module.css';

/** The billing page, which stays open so the plan can be paid for. */
const PAYING_PAGE = '/settings/billing/';

export function PaymentGate({ children, workspace: frame }: { children: ReactNode; workspace: ReactNode }) {
  const pathname = usePathname();
  // Read again now and then, so Silo opens on its own once the payment arrives.
  const standing = useQuery('readPaymentStanding', {}, { refreshMs: 15_000 });
  if (standing.data === undefined && standing.error === undefined) return <main id="main" className={styles.opening}><Loading label="Opening Silo" delayMs={0} /></main>;
  // Where the standing cannot be read, the server still refuses what it must: open as usual.
  if (standing.data === undefined || !standing.data.paymentRequired) return <>{frame}</>;
  const paying = pathname === PAYING_PAGE || pathname === PAYING_PAGE.slice(0, -1);
  if (paying && standing.data.mayPay) {
    return (
      <div className={styles.frame}>
        <main id="main" className={styles.main} tabIndex={-1}>
          <div className={styles.content}>{children}</div>
        </main>
      </div>
    );
  }
  return <PaymentRequired mayPay={standing.data.mayPay} />;
}

function PaymentRequired({ mayPay }: { mayPay: boolean }) {
  const workspace = useWorkspace();
  const organisation = workspace.memberships.find((m) => m.organisationId === workspace.session.organisationId)?.organisationName ?? 'Your organisation';
  return (
    <main id="main" className={own.page}>
      <section className={own.card} aria-labelledby="payment-required">
        <h1 id="payment-required" className={own.title}>{mayPay ? 'Pay for your plan to start' : `${organisation} has not been paid for yet`}</h1>
        {mayPay ? (
          <p className={own.text}>{organisation} is set up, but its plan has not been paid for. Nothing can be added or changed in it until it is,
            and Silo opens as soon as the payment arrives.</p>
        ) : (
          <p className={own.text}>Silo opens for you once whoever bought it finishes paying for its plan. They can do that from Settings › Billing;
            this page opens on its own when they have.</p>
        )}
        <div className={own.actions}>
          {mayPay ? <LinkButton href={PAYING_PAGE} variant="primary">Pay for your plan</LinkButton> : null}
          <Button onClick={() => void workspace.signOut()}>Sign out</Button>
        </div>
      </section>
    </main>
  );
}
