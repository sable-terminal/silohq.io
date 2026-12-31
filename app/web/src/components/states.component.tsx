'use client';

// What a region shows when it has nothing to show yet, nothing at all, or a failure. A failure
// says what happened in the person's terms, offers what can be done (try again, sign in,
// contact support), and quotes the correlation id so support can find the request. A refusal
// the cell decided (a bound, spec 12.1) is stated as the answer it is, not as a fault. A refusal
// that is only how the organisation is set (Siloes switched off) is said as that setting, with
// where to change it: no fault, so no alert colour and no reference.

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { ApiError, isApiError } from '../api/client.api.ts';
import { refusalWords, useQuery } from '../data/query.data.ts';
import { Button, LinkButton } from './button.component.tsx';
import { CopyButton } from './copy.component.tsx';
import { Icon, type IconName } from './icon.component.tsx';
import { NothingYet } from './nothingYet.component.tsx';
import { FAILURE_TITLES } from '../utils/failureTitles.util.ts';
import { Spinner } from './spinner.component.tsx';
import styles from './states.component.module.css';

/** Asks the shell to open a new support ticket, quoting a request. */
export function contactSupport(reference?: { correlationId?: string | undefined; route?: string | undefined }): void {
  window.dispatchEvent(new CustomEvent('silo:support', { detail: reference ?? {} }));
}

interface Explained {
  title: string;
  detail: string;
  icon: IconName;
  retry: boolean;
  support: boolean;
  /** How the organisation is set, not a fault: where to change it. */
  setting?: { href: string; label: string } | undefined;
  /** The detail is the server's own sentence and says it all: a one-line message shows it alone, without the title. */
  own?: boolean;
}

/** Refusals that are only how the organisation is set, by the code the cell gives them. */
const SETTINGS: Readonly<Record<string, Explained>> = {
  'siloes.disabled': {
    title: 'Siloes are off', icon: 'info', retry: false, support: false,
    detail: 'Your organisation doesn\'t keep data in Silo. An admin can turn this on.',
    setting: { href: '/settings/siloes/', label: 'Siloes settings' },
  },
  // Not a setting, but a fact of this Silo the person cannot change by trying again (the UI walkthrough).
  'ask.compile_unavailable': {
    title: 'Ask isn\'t set up', icon: 'info', retry: false, support: true,
    detail: 'This Silo has no AI model yet. Explore, search and apps still work.',
  },
  'discovery.disabled': {
    title: 'Discovery is off', icon: 'info', retry: false, support: false,
    detail: 'An admin can turn it on.',
    setting: { href: '/settings/discovery/', label: 'Discovery settings' },
  },
  // ENG-569: the organisation turned custom pieces off; the rest of the app still works.
  'studio.custom_pieces_off': {
    title: 'Custom pieces are off', icon: 'info', retry: false, support: false,
    detail: 'An admin can turn them on.',
    setting: { href: '/settings/custom-pieces/', label: 'Custom piece settings' },
  },
};

/** A failure in the person's terms: a few words, and at most one short sentence of what to do (ENG-858). */
export function explain(error: unknown): Explained {
  const t = FAILURE_TITLES;
  if (isApiError(error) && SETTINGS[error.code] !== undefined) return SETTINGS[error.code]!;
  // A part of Silo this install's build leaves out (ENG-702), in the gateway's words: trying again changes nothing.
  if (isApiError(error) && error.code === 'gateway.not_in_this_silo') {
    return { title: t.leftOut, detail: error.sentence, icon: 'info', retry: false, support: false, own: true };
  }
  if (!isApiError(error)) {
    return { title: t.unknown, detail: 'Try again. If it keeps happening, contact support.', icon: 'error', retry: true, support: true };
  }
  switch (error.kind) {
    case 'offline': return { title: t.offline, detail: 'Check your connection and try again.', icon: 'offline', retry: true, support: false };
    case 'timeout': return { title: t.timeout, detail: 'Try again.', icon: 'clock', retry: true, support: true };
    case 'unauthenticated': return { title: t.unauthenticated, detail: 'Sign in again to carry on.', icon: 'lock', retry: false, support: false };
    case 'mfa': return { title: t.mfa, detail: 'Enter your second factor to carry on.', icon: 'lock', retry: false, support: false };
    case 'forbidden': return { title: t.forbidden, detail: error.sentence, icon: 'lock', retry: false, support: false, own: true };
    case 'not_found': return { title: t.notFound, detail: 'It may have been deleted, or you don\'t have access.', icon: 'info', retry: false, support: false };
    case 'paused': return { title: t.paused, detail: error.sentence, icon: 'pause', retry: false, support: false, own: true };
    case 'refused': return { title: t.refused, detail: error.sentence, icon: 'info', retry: false, support: false, own: true };
    case 'overloaded': {
      const wait = error.retryAfterSeconds === undefined ? 'Try again in a moment.' : `Try again in ${error.retryAfterSeconds} seconds.`;
      return { title: t.overloaded, detail: wait, icon: 'clock', retry: true, support: false };
    }
    case 'unavailable': return { title: t.unavailable, detail: error.sentence, icon: 'warning', retry: true, support: true };
    case 'validation': case 'conflict': return { title: t.invalid, detail: error.sentence, icon: 'warning', retry: false, support: false, own: true };
    default: return { title: t.unknown, detail: 'Try again. If it keeps happening, contact support with the reference.', icon: 'error', retry: true, support: true };
  }
}

/** A part of Silo the organisation has switched off: what it is, and where to switch it on. */
function SettingState({ said, setting }: { said: Explained; setting: { href: string; label: string } }) {
  return (
    <div className={styles.block} role="status" data-grow="empty" data-kind="none">
      <Ghost shape="table" />
      <div className={styles.card} data-empty-part="card">
        <span className={[styles.blockIcon, styles.blockIconQuiet].join(' ')} aria-hidden="true" data-empty-part="icon"><Icon name={said.icon} size={22} /></span>
        <h2 className={styles.blockTitle} data-empty-part="title">{said.title}</h2>
        <p className={styles.blockDetail} data-empty-part="detail">{said.detail}</p>
        <div className={styles.actions}><LinkButton href={setting.href} icon="settings">{setting.label}</LinkButton></div>
      </div>
    </div>
  );
}

/**
 * A refusal for want of a permission, in the person's words (ENG-564): what the permission lets people do, and that an
 * administrator can give it, rather than "you do not have permission to do that".
 */
function useRefusal(error: unknown): string | undefined {
  const permission = isApiError(error) && error.kind === 'forbidden' && typeof error.details['permission'] === 'string' ? error.details['permission'] : undefined;
  const held = useQuery('readMyPermissions', permission === undefined ? null : {}, { staleMs: 5 * 60_000 });
  if (permission === undefined) return undefined;
  const entry = held.data?.permissions.find((p) => p.id === permission);
  // Held everywhere and refused all the same (a marking, a resource of someone else's): the server's own words say why.
  if (entry !== undefined && entry.held && entry.organisationWide) return undefined;
  return refusalWords(entry, held.data?.superAdmins ?? []);
}

/** A failure inside a form or beside a control: one line, with the reference. */
export function ErrorMessage({ error, onRetry }: { error: unknown; onRetry?: (() => void) | undefined }) {
  const refusal = useRefusal(error);
  const said = refusal === undefined ? explain(error) : { ...explain(error), detail: refusal };
  // How the organisation is set (a whole part switched off), not a fault: said as the page's panel.
  if (said.setting !== undefined) return <SettingState said={said} setting={said.setting} />;
  const ref = error instanceof ApiError ? error.correlationId : undefined;
  const detail = said.own === true || refusal !== undefined ? said.detail : `${said.title}. ${said.detail}`;
  return (
    <div className={styles.inline} role="alert">
      <Icon name={said.icon} size={16} className={styles.inlineIcon} />
      <div className={styles.inlineText}>
        <span>{detail}</span>
        {ref !== undefined && said.support ? <span className={styles.reference}>Reference {ref} <CopyButton value={ref} label="Copy reference" /></span> : null}
      </div>
      {onRetry !== undefined && said.retry ? <Button size="sm" onClick={onRetry}>Try again</Button> : null}
    </div>
  );
}

/** A failure in place of a region's content. */
export function ErrorState({ error, onRetry, what }: { error: unknown; onRetry?: (() => void) | undefined; what?: string | undefined }) {
  const refusal = useRefusal(error);
  const said = refusal === undefined ? explain(error) : { ...explain(error), detail: refusal };
  if (said.setting !== undefined) return <SettingState said={said} setting={said.setting} />;
  const ref = error instanceof ApiError ? error.correlationId : undefined;
  const route = error instanceof ApiError ? error.route : undefined;
  return (
    <div className={styles.block} role="alert" data-grow="empty" data-kind="error">
      <div className={styles.card} data-empty-part="card">
        <span className={[styles.blockIcon, styles.blockIconDanger].join(' ')} aria-hidden="true" data-empty-part="icon"><Icon name={said.icon} size={22} /></span>
        <h2 className={styles.blockTitle} data-empty-part="title">{what !== undefined && said.retry ? `${what} didn't load` : said.title}</h2>
        <p className={styles.blockDetail} data-empty-part="detail">{said.detail}</p>
        {ref !== undefined && refusal === undefined ? <p className={styles.reference}>Reference {ref} <CopyButton value={ref} label="Copy reference" /></p> : null}
        <div className={styles.actions}>
          {onRetry !== undefined && said.retry ? <Button onClick={onRetry} icon="refresh">Try again</Button> : null}
          {said.support ? <Button variant="ghost" icon="ticket" onClick={() => contactSupport({ correlationId: ref, route })}>Contact support</Button> : null}
        </div>
      </div>
    </div>
  );
}

/** The faint outline of what a place will hold, behind its empty state (D340). */
export type GhostShape = 'table' | 'cards' | 'list' | 'none';

export function Ghost({ shape }: { shape: GhostShape }) {
  if (shape === 'none') return null;
  if (shape === 'cards') {
    return (
      <div className={styles.ghost} aria-hidden="true">
        <div className={styles.ghostCards}>{Array.from({ length: 12 }, (_, i) => <span key={i} className={styles.ghostCard}><i /><i /><i /></span>)}</div>
      </div>
    );
  }
  if (shape === 'list') {
    return (
      <div className={styles.ghost} aria-hidden="true">
        <div className={styles.ghostList}>{Array.from({ length: 12 }, (_, i) => <span key={i} className={styles.ghostItem}><b /><i /><i /></span>)}</div>
      </div>
    );
  }
  return (
    <div className={styles.ghost} aria-hidden="true">
      <div className={styles.ghostTable}>
        <span className={styles.ghostHead}><i /><i /><i /><i /><i /></span>
        {Array.from({ length: 16 }, (_, i) => <span key={i} className={styles.ghostRow}><i /><i /><i /><i /><i /></span>)}
      </div>
    </div>
  );
}

/**
 * Nothing here (D340, Tommy chose "Ghost preview"): over a faint outline of what the place will
 * hold, a card with what it is for and how to fill it. kind "start" is a place not yet set up
 * (Silo's "nothing here yet" farm, ENG-856: Tommy, 31 Dec 2026); "none" is nothing found for a search or
 * filter (a quiet icon, the outline dimmer).
 */
export function EmptyState({ icon = 'info', title, children, action, secondary, kind = 'start', ghost = 'table' }: {
  icon?: IconName;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  /** A second, lesser action beside the first: a link to learn more, or another way in. */
  secondary?: ReactNode;
  kind?: 'start' | 'none';
  /** What the place will hold, drawn faintly behind: rows, cards or a list. */
  ghost?: GhostShape;
}) {
  return (
    <div className={styles.block} data-grow="empty" data-kind={kind}>
      <Ghost shape={ghost} />
      <div className={styles.card} data-empty-part="card">
        {kind === 'start'
          ? <span className={styles.blockArt} aria-hidden="true" data-empty-part="art"><NothingYet /></span>
          : <span className={[styles.blockIcon, styles.blockIconQuiet].join(' ')} aria-hidden="true" data-empty-part="icon"><Icon name={icon} size={22} /></span>}
        <h2 className={styles.blockTitle} data-empty-part="title">{title}</h2>
        {children !== undefined ? <div className={styles.blockDetail} data-empty-part="detail">{children}</div> : null}
        {action !== undefined || secondary !== undefined ? <div className={styles.actions}>{action}{secondary}</div> : null}
      </div>
    </div>
  );
}

/**
 * Nothing in a small list (D340): a slim dashed line, an icon and the sentence. As the last part
 * of what stretches to the page's bottom it fills that space, its words in the middle.
 */
export function EmptyNote({ icon = 'info', children }: { icon?: IconName; children: ReactNode }) {
  return (
    <div className={styles.note} data-grow="note">
      <Icon name={icon} size={15} className={styles.noteIcon} />
      <span>{children}</span>
    </div>
  );
}

/** Loading, said once for assistive technology; shown only after a moment, so a fast answer never flickers. */
export function Loading({ label = 'Loading', delayMs = 200, block = true }: { label?: string; delayMs?: number; block?: boolean }) {
  const [visible, setVisible] = useState(delayMs === 0);
  useEffect(() => {
    if (delayMs === 0) return undefined;
    const timer = setTimeout(() => setVisible(true), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs]);
  return (
    <div className={block ? styles.loading : styles.loadingInline} role="status" aria-live="polite">
      {visible ? <><Spinner size={block ? 20 : 14} /><span>{label}…</span></> : <span className="visually-hidden">{label}…</span>}
    </div>
  );
}

/** Placeholder lines while a list or table loads. */
export function Skeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className={styles.skeleton} aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => <div key={i} className={styles.skeletonRow} />)}
    </div>
  );
}
