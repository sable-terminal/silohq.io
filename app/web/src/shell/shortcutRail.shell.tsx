'use client';

// The person's own shortcuts, down the right of every page (D345): the places they chose to keep
// to hand, in their order, kept with their account so they follow them to any device. Narrow,
// each is an icon (its area's) with its name on hover; opened, each is a line with its name, to
// rename, move, remove or open beside the page in view (the split screen; D346). The plus keeps the page open now: its address, less any search's
// words (a search is never kept), under a name the person gives it. Opened or narrow is kept in
// this browser.

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import type { Output } from '../api/client.api.ts';
import { Button, IconButton } from '../components/button.component.tsx';
import { FormActions, TextField } from '../components/field.component.tsx';
import { Icon, type IconName } from '../components/icon.component.tsx';
import { Popover } from '../components/popover.component.tsx';
import { ErrorMessage } from '../components/states.component.tsx';
import { Tooltip } from '../components/tooltip.component.tsx';
import { useMutation, useQuery } from '../data/query.data.ts';
import { areaOf } from '../navigation/places.navigation.ts';
import { openBeside } from './split.shell.tsx';
import styles from './shortcutRail.shell.module.css';
import { useAction } from '../hooks/action.hook.ts';

type Shortcut = Output<'listShortcuts'>['shortcuts'][number];
const OPEN_KEY = 'silo.shortcuts.open';

/** The address a shortcut keeps: this page's path and query, never a search's words. */
function hereOf(pathname: string, params: URLSearchParams): string {
  const kept = new URLSearchParams(params);
  for (const words of ['q', 'search']) kept.delete(words);
  const query = kept.toString();
  return `${pathname}${query === '' ? '' : `?${query}`}`;
}

const iconOf = (href: string): IconName => areaOf(href.split('?')[0]!)?.icon ?? 'link';

/** Keep this page: a name for it, the page's own title to start with. */
function AddShortcut({ href, close }: { href: string; close: () => void }) {
  const add = useAction('addShortcut', { said: 'Kept as a shortcut in the rail',  invalidates: ['listShortcuts'] });
  const [label, setLabel] = useState(() => (typeof document === 'undefined' ? '' : document.title.replace(/ · Silo$/, '')).slice(0, 80));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if ((await add.run({ body: { label: label.trim(), href } })).ok) close();
  };
  return (
    <form className={styles.form} onSubmit={(e) => void submit(e)}>
      <p className={styles.formTitle}>Keep this page as a shortcut</p>
      <TextField label="Name" required maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} autoFocus />
      <p className={styles.formHref}>{href}</p>
      {add.error !== undefined ? <ErrorMessage error={add.error} /> : null}
      <FormActions>
        <Button size="sm" onClick={close}>Cancel</Button>
        <Button size="sm" type="submit" variant="primary" pending={add.pending} blocked={add.blocked} disabled={label.trim() === ''}>Keep it</Button>
      </FormActions>
    </form>
  );
}

/** One shortcut, opened: its name to open it, and to rename, move or remove it. */
function Line({ shortcut, index, count, current }: { shortcut: Shortcut; index: number; count: number; current: boolean }) {
  const update = useAction('updateShortcut', { failures: 'toast',  invalidates: ['listShortcuts'] });
  const remove = useAction('removeShortcut', { failures: 'toast', said: 'Shortcut removed',  invalidates: ['listShortcuts'] });
  const [renaming, setRenaming] = useState(false);
  const [label, setLabel] = useState(shortcut.label);
  if (renaming) {
    return (
      <li className={styles.line}>
        <form className={styles.rename} onSubmit={async (e) => {
          e.preventDefault();
          if ((await update.run({ params: { shortcutId: shortcut.id }, body: { label: label.trim() } })).ok) setRenaming(false);
        }}>
          <TextField label={`Rename ${shortcut.label}`} hideLabel required maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} autoFocus />
          <IconButton label="Save the name" icon="check" size="sm" type="submit" disabled={label.trim() === ''} />
          <IconButton label="Cancel" icon="close" size="sm" onClick={() => { setRenaming(false); setLabel(shortcut.label); }} />
        </form>
      </li>
    );
  }
  return (
    <li className={styles.line} data-current={current ? '' : undefined}>
      <Link href={shortcut.href as never} className={styles.lineLink} aria-current={current ? 'page' : undefined}>
        <Icon name={iconOf(shortcut.href)} size={15} /><span className={styles.lineLabel}>{shortcut.label}</span>
      </Link>
      <span className={styles.lineTools}>
        <IconButton label={`Open ${shortcut.label} beside this page`} icon="panelRight" size="sm" tooltip={false} onClick={() => openBeside(shortcut.href)} />
        <IconButton label={`Move ${shortcut.label} up`} icon="chevronUp" size="sm" tooltip={false} disabled={index === 0}
          onClick={() => void update.run({ params: { shortcutId: shortcut.id }, body: { position: index } })} />
        <IconButton label={`Move ${shortcut.label} down`} icon="chevronDown" size="sm" tooltip={false} disabled={index === count - 1}
          onClick={() => void update.run({ params: { shortcutId: shortcut.id }, body: { position: index + 2 } })} />
        <IconButton label={`Rename ${shortcut.label}`} icon="edit" size="sm" tooltip={false} onClick={() => setRenaming(true)} />
        <IconButton label={`Remove ${shortcut.label}`} icon="close" size="sm" tooltip={false} pending={remove.pending}
          onClick={() => void remove.run({ params: { shortcutId: shortcut.id } })} />
      </span>
    </li>
  );
}

export function ShortcutRail() {
  const pathname = usePathname();
  const params = useSearchParams();
  const list = useQuery('listShortcuts', {}, { staleMs: 5 * 60_000 });
  const [open, setOpen] = useState(false);
  useEffect(() => {
    try {
      setOpen(window.localStorage.getItem(OPEN_KEY) === '1');
    } catch {
      // A convenience only.
    }
  }, []);
  const toggle = () => {
    setOpen(!open);
    try {
      window.localStorage.setItem(OPEN_KEY, open ? '0' : '1');
    } catch {
      // A convenience only.
    }
  };
  const here = hereOf(pathname, new URLSearchParams(params.toString()));
  const shortcuts = list.data?.shortcuts ?? [];
  const kept = shortcuts.some((s) => s.href === here);
  const add = (
    <Popover label="Keep this page as a shortcut" side="left" align="start" renderTrigger={(props) => (
      <Button {...props} variant="ghost" size="sm" icon={kept ? 'check' : 'plus'} className={open ? styles.addWide : styles.add}
        aria-label={kept ? 'This page is a shortcut: keep it again' : 'Keep this page as a shortcut'}>
        {open ? (kept ? 'Kept' : 'Add this page') : undefined}
      </Button>
    )}>
      {(close) => <AddShortcut href={here} close={close} />}
    </Popover>
  );

  return (
    <nav className={[styles.rail, open ? styles.open : ''].filter(Boolean).join(' ')} aria-label="Your shortcuts">
      <div className={styles.head}>
        {open ? <span className={styles.title}>Shortcuts</span> : null}
        <IconButton label={open ? 'Narrow the shortcuts' : 'Open the shortcuts'} icon={open ? 'sidebarCollapse' : 'sidebarExpand'} size="sm" onClick={toggle} />
      </div>
      {add}
      {open ? (
        shortcuts.length === 0 ? (
          <p className={styles.empty}>Keep the pages you use most: <strong>Add this page</strong> keeps the one open now. They follow you to any device.</p>
        ) : (
          <ul className={styles.lines}>
            {shortcuts.map((s, i) => <Line key={s.id} shortcut={s} index={i} count={shortcuts.length} current={s.href === here} />)}
          </ul>
        )
      ) : (
        <ul className={styles.icons}>
          {shortcuts.map((s) => (
            <li key={s.id}>
              <Tooltip content={s.label} side="left">
                <Link href={s.href as never} className={styles.icon} aria-label={s.label} aria-current={s.href === here ? 'page' : undefined}>
                  <Icon name={iconOf(s.href)} size={17} />
                  <span className={styles.initial} aria-hidden="true">{s.label.charAt(0).toUpperCase()}</span>
                </Link>
              </Tooltip>
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}
