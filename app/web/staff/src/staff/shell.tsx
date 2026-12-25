'use client';

// The staff console's frame (ENG-745): the web client's design, its own frame. A dark bar down the left with Silo's
// wordmark marked Staff and the console's pages; along the top, who is signed in and signing out. Without a staff
// session it goes to sign-in, coming back to the page asked for.

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { isApiError } from '../../../src/api/client.api.ts';
import { Wordmark } from '../../../src/components/brand.component.tsx';
import { Button } from '../../../src/components/button.component.tsx';
import { Icon, type IconName } from '../../../src/components/icon.component.tsx';
import { ErrorState, Loading } from '../../../src/components/states.component.tsx';
import { ToastProvider } from '../../../src/components/toast.component.tsx';
import { staffCall } from './client.ts';
import { StaffSelfContext, useStaffQuery, type StaffSelf } from './data.ts';
import styles from './shell.module.css';

const PAGES: readonly { href: string; label: string; icon: IconName; match: (path: string) => boolean; shown?: (me: StaffSelf) => boolean }[] = [
  { href: '/', label: 'Organisations', icon: 'building', match: (p) => p === '/' || p.startsWith('/organisations') },
  { href: '/invoices/', label: 'Invoices', icon: 'document', match: (p) => p.startsWith('/invoices') },
  { href: '/enquiries/', label: 'Enquiries', icon: 'ticket', match: (p) => p.startsWith('/enquiries') },
  { href: '/settings/xero/', label: 'Xero', icon: 'settings', match: (p) => p.startsWith('/settings/xero') },
  // D-50: the members of staff, for those who review or manage them; and the person's own security keys, where the
  // portal checks them.
  // At /people/: the portal keeps /staff/ for its API.
  { href: '/people/', label: 'Staff', icon: 'user', match: (p) => p.startsWith('/people'), shown: (me) => me.capabilities.some((c) => c === 'staff.review' || c === 'staff.manage') },
  { href: '/settings/keys/', label: 'Security keys', icon: 'key', match: (p) => p.startsWith('/settings/keys'), shown: (me) => me.keysChecked },
];

/** Where sign-in brings the member of staff back to: a page of this console only. */
export const returnPath = (next: string | null): string => (next !== null && /^\/(?!\/)[A-Za-z0-9/_?=&%.-]*$/.test(next) ? next : '/');

export function StaffShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const path = usePathname() ?? '/';
  const self = useStaffQuery('readStaffSelf', {});
  const signedOut = self.status === 'error' && isApiError(self.error) && self.error.kind === 'unauthenticated';
  useEffect(() => {
    if (signedOut) router.replace(`/sign-in/?next=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`);
  }, [signedOut, router]);
  if (self.data === undefined) {
    return (
      <main className={styles.waiting}>
        {self.status === 'error' && !signedOut ? <ErrorState error={self.error} what="Your staff session" onRetry={self.refetch} /> : <Loading label="Opening the staff console" />}
      </main>
    );
  }
  const me = self.data;
  return (
    <StaffSelfContext.Provider value={me}>
      <ToastProvider>
        <div className={styles.frame}>
          <nav className={styles.sidebar} aria-label="Staff console">
            <Link href="/" className={styles.brand}>
              <Wordmark className={styles.wordmark} label="Silo" />
              <span className={styles.staffMark}>Staff</span>
            </Link>
            <ul className={styles.pages}>
              {PAGES.filter((p) => p.shown === undefined || p.shown(me)).map((p) => (
                <li key={p.href}>
                  <Link href={p.href} className={[styles.page, p.match(path) ? styles.current : ''].filter(Boolean).join(' ')}
                    aria-current={p.match(path) ? 'page' : undefined}>
                    <Icon name={p.icon} size={18} />
                    <span>{p.label}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <div className={styles.column}>
            <header className={styles.header}>
              <span className={styles.where}>Silo staff console</span>
              <div className={styles.who}>
                <span className={styles.name}>{me.displayName}</span>
                <span className={styles.clearance}>{me.clearance.toUpperCase()}</span>
                <Button size="sm" icon="signOut" onClick={() => void staffCall('endStaffSession').finally(() => router.replace('/sign-in/'))}>Sign out</Button>
              </div>
            </header>
            <main id="main" className={styles.main}>{children}</main>
          </div>
        </div>
      </ToastProvider>
    </StaffSelfContext.Provider>
  );
}
