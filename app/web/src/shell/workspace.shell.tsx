'use client';

// The workspace frame: the sidebar, the header, the organisation's banners, the page, Ask
// (floating, or docked beside the page; D345), a second page beside the first (the split screen;
// D346), the person's shortcuts down the right, and the status line (spec 33.2's five regions),
// with the keyboard shortcuts, toasts, and the search palette. Each region fails on its own: a
// fault in the page leaves the frame working. A page opened beside another is shown alone, its
// frame left to the page around it.

import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Boundary } from '../components/boundary.component.tsx';
import { ErrorState, Loading } from '../components/states.component.tsx';
import { ToastProvider } from '../components/toast.component.tsx';
import { useClientStatus } from '../data/query.data.ts';
import { useCountUse } from '../hooks/learning.hook.ts';
import { useWebPushSync } from '../hooks/webPush.hook.ts';
import { placeOf, trailOf } from '../navigation/places.navigation.ts';
import { AskLauncher } from './ask.shell.tsx';
import { Banners } from './banners.shell.tsx';
import { useWorkspace, WorkspaceProvider } from './context.shell.tsx';
import { PageGate } from './pageGate.shell.tsx';
import { PaymentGate } from './paymentGate.shell.tsx';
import { Header } from './header.shell.tsx';
import { rememberPlace, SearchPalette } from './search.shell.tsx';
import { typing } from './shortcuts.shell.ts';
import { ShortcutRail } from './shortcutRail.shell.tsx';
import { AreaTabs } from './areaTabs.shell.tsx';
import { Sidebar } from './sidebar.shell.tsx';
import { inPane, SplitPane } from './split.shell.tsx';
import { StatusLine } from './status.shell.tsx';
import styles from './workspace.shell.module.css';

function Frame({ children }: { children: ReactNode }) {
  const workspace = useWorkspace();
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [embedded] = useState(inPane);
  const row = useRef<HTMLDivElement | null>(null);
  // A browser allowed notifications tells Silo its subscription again, once a session (D309).
  useWebPushSync();

  // Places opened, for search's recent list, and counted for what Silo learns from how they work (their own model, stage 4).
  const countUse = useCountUse();
  useEffect(() => {
    const where = placeOf(pathname);
    if (where !== undefined) {
      rememberPlace(where.place.href, trailOf(where).join(' › '));
      if (!embedded && /^\/[a-z0-9/_-]{0,199}$/.test(where.place.href)) countUse({ elementKind: 'page', elementId: where.place.href, how: 'opened' });
    }
    setMobileOpen(false);
  }, [pathname]);

  // A failure anywhere asked to contact support: open a ticket quoting it.
  useEffect(() => {
    const support = (event: Event) => {
      const detail = (event as CustomEvent<{ correlationId?: string; route?: string }>).detail ?? {};
      workspace.openPanel({ name: 'tickets', query: 'new', correlationId: detail.correlationId, route: detail.route });
    };
    window.addEventListener('silo:support', support);
    return () => window.removeEventListener('silo:support', support);
  }, [workspace]);

  // Keyboard shortcuts (shortcuts.shell.ts).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (mod && key === 'k') {
        event.preventDefault();
        workspace.openPanel('search');
        return;
      }
      if (mod && key === 'b') {
        event.preventDefault();
        workspace.setPreferences({ railCollapsed: !workspace.preferences.railCollapsed });
        return;
      }
      if (mod && key === 'j') {
        event.preventDefault();
        workspace.setPreferences({ askPanelOpen: !workspace.preferences.askPanelOpen });
        return;
      }
      if (mod || event.altKey || typing(event.target) || document.querySelector('dialog[open]') !== null) return;
      if (event.key === '/') {
        event.preventDefault();
        workspace.openPanel('search');
      } else if (event.key === '?') {
        event.preventDefault();
        workspace.openPanel({ name: 'help', query: 'shortcuts' });
      } else if (key === 'n') {
        event.preventDefault();
        workspace.openPanel('create');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [workspace]);

  // The split screen's second page: the page alone.
  if (embedded) {
    return (
      <div className={styles.frame}>
        <main id="main" className={styles.main} tabIndex={-1}>
          <div className={styles.content}>
            <Boundary what="This page" resetKey={pathname}><PageGate>{children}</PageGate></Boundary>
          </div>
        </main>
        <SearchPalette />
      </div>
    );
  }

  return (
    <div className={styles.frame}>
      <a href="#main" className="skip-link">Skip to the page</a>
      <Boundary what="The sidebar">
        <Sidebar mobileOpen={mobileOpen} onNavigate={() => setMobileOpen(false)} />
      </Boundary>
      {mobileOpen ? <button type="button" className={styles.scrim} aria-label="Close the menu" onClick={() => setMobileOpen(false)} /> : null}
      <div className={styles.column}>
        <Boundary what="The header">
          <Header onOpenSidebar={() => setMobileOpen(true)} />
        </Boundary>
        <Banners />
        <div className={styles.row} ref={row}>
          <main id="main" className={styles.main} tabIndex={-1}>
            <AreaTabs />
            {/* The page takes what the area's tabs leave, so a page the window's height never scrolls by the tabs' height. */}
            <div className={styles.content}>
              <Boundary what="This page" resetKey={pathname}><PageGate>{children}</PageGate></Boundary>
            </div>
          </main>
          <Boundary what="The page beside">
            <SplitPane row={row} />
          </Boundary>
          <Boundary what="Ask">
            <AskLauncher docked />
          </Boundary>
          <Boundary what="Your shortcuts">
            <ShortcutRail />
          </Boundary>
        </div>
        <StatusLine />
      </div>
      <Boundary what="Ask">
        <AskLauncher docked={false} />
      </Boundary>
      <SearchPalette />
    </div>
  );
}

/** Opening, and why it is taking a while when the reason is known: offline, or asked to wait. */
function Opening() {
  const status = useClientStatus();
  const label = status.offline ? 'Opening Silo: waiting for the network' : status.overloadedUntil !== undefined ? 'Opening Silo: it asked us to wait a moment, and will be tried again' : 'Opening Silo';
  return <Loading label={label} delayMs={0} />;
}

export function Workspace({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <WorkspaceProvider fallback={(opening) => (
        <main id="main" className={styles.opening}>
          {opening.state === 'opening' ? <Opening /> : <ErrorState error={opening.error} what="Silo" onRetry={opening.retry} />}
        </main>
      )}>
        {/* ENG-773: an organisation not yet paid for opens only its billing page, to pay. */}
        <PaymentGate workspace={<Frame>{children}</Frame>}>{children}</PaymentGate>
      </WorkspaceProvider>
    </ToastProvider>
  );
}
