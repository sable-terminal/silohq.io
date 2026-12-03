'use client';

// The top of Home (D302; one strip since D329): a box to ask Silo a question, and the
// organisation at a glance, in four columns: its connections, its ontology's object types, its
// people and its published apps. Each column shows its figure and opens its home, or, while there
// is nothing yet, the step that starts it, with the button that does it (what it is for as its title). The figures are the reads the person may make; a
// column whose read they may not make is not shown, and one whose read failed says so rather
// than showing a nought.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { Icon, type IconName } from '../../components/icon.component.tsx';
import { useUnseenTypes } from '../../hooks/vocabulary.hook.ts';
import { usePermit, useQuery, type QueryResult } from '../../data/query.data.ts';
import styles from './estate.view.module.css';

/**
 * Asks Silo, from Home: the question starts a thread in Ask and is answered there. One box with one job; searching for a
 * record, a file or a page is the header's search (/ or Cmd K), never a second box here.
 */
export function HomeAsk() {
  const router = useRouter();
  const id = useId();
  const [text, setText] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const q = text.trim();
    router.push((q === '' ? '/ask/threads/' : `/ask/threads/?new=1&q=${encodeURIComponent(q)}`) as never);
  };
  return (
    <form className={styles.search} onSubmit={submit} aria-labelledby={`${id}-label`}>
      <label id={`${id}-label`} htmlFor={id} className="visually-hidden">Ask Silo a question</label>
      <span className={styles.searchIcon} aria-hidden="true"><Icon name="ask" size={20} /></span>
      <input id={id} type="text" className={styles.searchInput} value={text} onChange={(e) => setText(e.target.value)}
        placeholder="Ask about your business: which suppliers are late, what did we spend last month…" autoComplete="off" />
      <Button type="submit" variant="primary" icon="send">Ask</Button>
    </form>
  );
}

interface Column {
  id: string;
  icon: IconName;
  /** The column's name once started, and its figure. */
  label: string;
  read: QueryResult<unknown>;
  figure: number | undefined;
  detail: ReactNode;
  open: { label: string; href: string };
  /** Whether there is something yet; until then the column is the step that starts it. */
  started: boolean;
  start: { title: string; copy: string; action: string; href: string };
}

const count = (n: number) => n.toLocaleString('en-GB');
const plural = (n: number, one: string, many: string) => `${count(n)} ${n === 1 ? one : many}`;

function connectionsColumn(read: QueryResult<Output<'listConnections'>>): Column {
  const held = (read.data?.connections ?? []).filter((c) => c.status !== 'revoked');
  const live = held.filter((c) => c.status === 'active').length;
  const halted = held.filter((c) => c.status === 'halted').length;
  const setting = held.length - live - halted;
  return {
    id: 'connections', icon: 'plug', label: 'Connections', read, figure: read.data === undefined ? undefined : live,
    detail: halted > 0 ? <span className={styles.warn}>{count(halted)} halted</span>
      : setting > 0 ? <span>live, {count(setting)} being set up</span> : <span>live</span>,
    open: { label: 'Open Connections', href: '/connect/connections/' }, started: held.length > 0,
    start: {
      title: 'Connect a system', copy: 'Connect the systems your organisation runs on, so that Silo can read them.',
      action: 'Add a connection', href: '/connect/connections/?new=1',
    },
  };
}

function ontologyColumn(read: QueryResult<Output<'readVocabulary'>>): Column {
  const types = read.data?.objectTypes.length ?? 0;
  const links = read.data?.linkTypes.length ?? 0;
  return {
    id: 'ontology', icon: 'ontology', label: 'Object types', read, figure: read.data === undefined ? undefined : types,
    detail: <span>{plural(links, 'link type', 'link types')}</span>,
    open: { label: 'Open the organisation model', href: '/ontology/model/' }, started: types > 0,
    start: {
      title: 'Model your ontology', copy: 'Turn what your systems hold into the objects, links and Actions your people work with.',
      action: 'Derive the ontology', href: '/ontology/derive/',
    },
  };
}

function peopleColumn(read: QueryResult<Output<'listMembers'>>): Column {
  const members = read.data?.members ?? [];
  const active = members.filter((m) => m.status === 'active').length;
  const invited = members.filter((m) => m.status === 'invited').length;
  return {
    id: 'people', icon: 'people', label: 'People', read, figure: read.data === undefined ? undefined : active,
    detail: invited > 0 ? <span>{plural(invited, 'invitation', 'invitations')} open</span> : <span>active</span>,
    open: { label: 'Members and invitations', href: '/settings/people/' }, started: active > 1 || invited > 0,
    start: {
      title: 'Invite your team', copy: 'Give people seats and roles. Each person sees only what their permissions allow.',
      action: 'Invite people', href: '/settings/people/?new=1',
    },
  };
}

function appsColumn(read: QueryResult<Output<'listApps'>>): Column {
  const apps = read.data?.apps.length ?? 0;
  return {
    id: 'apps', icon: 'studio', label: 'Published apps', read, figure: read.data === undefined ? undefined : apps,
    detail: <span>{apps >= 200 ? 'the 200 most recent' : 'for your organisation'}</span>,
    open: { label: 'Open Studio', href: '/studio/apps/' }, started: apps > 0,
    start: {
      title: 'Build an app', copy: 'Put the objects, figures and Actions a team needs on one screen.',
      action: 'Create an app', href: '/studio/apps/?new=1',
    },
  };
}

/** The organisation's published apps, shared with the apps on Home's right. */
export function usePublishedApps(allowed: boolean | undefined) {
  return useQuery('listApps', allowed === false ? null : { query: { filter: 'published', limit: 200 } }, { staleMs: 60_000 });
}

export function Estate() {
  const id = useId();
  const can = {
    connections: usePermit('listConnections').allowed,
    ontology: usePermit('readVocabulary').allowed,
    people: usePermit('listMembers').allowed,
    apps: usePermit('listApps').allowed,
  };
  const connections = useQuery('listConnections', can.connections === true ? { query: { limit: 500 } } : null, { staleMs: 60_000 });
  const vocabulary = useQuery('readVocabulary', can.ontology === true ? { query: {} } : null, { staleMs: 5 * 60_000 });
  const members = useQuery('listMembers', can.people === true ? { query: { limit: 500 } } : null, { staleMs: 60_000 });
  const apps = usePublishedApps(can.apps);
  // Types the organisation has from systems this person has no access to: not theirs to make again.
  const unseen = useUnseenTypes();

  const columns = [
    can.connections === true ? connectionsColumn(connections) : undefined,
    can.ontology === true ? ontologyColumn(vocabulary) : undefined,
    can.people === true ? peopleColumn(members) : undefined,
    can.apps !== false ? appsColumn(apps) : undefined,
  ].filter((c): c is Column => c !== undefined);
  if (columns.length === 0) return null;
  const known = columns.filter((c) => c.read.data !== undefined);
  const done = known.filter((c) => c.started).length;
  // Object types are made from a connected system: until one is live, that step waits on connecting.
  const live = (connections.data?.connections ?? []).some((c) => c.status === 'active');
  const waitsOn = (c: Column) => (c.id !== 'ontology' ? undefined
    : unseen ? 'Your organisation has object types, but from systems you have no access to yet. Ask a connection\'s owner to give you access on its Access tab.'
      : can.connections === true && !live ? 'Connect a system first: object types are made from what it holds.' : undefined);
  // The one step to take next, marked, so the card reads as an order rather than four equal asks.
  const next = known.find((c) => !c.started && waitsOn(c) === undefined)?.id;

  return (
    <section className={styles.estate} aria-labelledby={id}>
      <div className={styles.estateHead}>
        <h2 id={id} className={styles.estateTitle}>Your organisation at a glance</h2>
        {known.length === columns.length && done < columns.length
          ? <span className={styles.progress}>{done} of {columns.length} set up</span> : null}
      </div>
      <div className={styles.columns} data-count={columns.length}>
        {columns.map((c) => <EstateColumn key={c.id} column={c} next={c.id === next} waitsOn={waitsOn(c)} />)}
      </div>
    </section>
  );
}

function EstateColumn({ column: c, next, waitsOn }: { column: Column; next: boolean; waitsOn: string | undefined }) {
  const id = useId();
  const failed = c.read.status === 'error' && c.read.data === undefined;
  const starting = c.read.data !== undefined && !c.started;
  if (starting) {
    return (
      <section className={styles.column} aria-labelledby={id}>
        <div className={styles.columnHead}>
          <span className={[styles.tile, styles.tileStart].join(' ')} aria-hidden="true"><Icon name={c.icon} size={18} /></span>
          <h3 id={id} className={styles.columnTitle}>{c.start.title}</h3>
          {next ? <span className={styles.nextTag}>Next</span> : null}
        </div>
        <p className={styles.copy}>{waitsOn ?? c.start.copy}</p>
        <div className={styles.actions}>
          {waitsOn === undefined ? <LinkButton href={c.start.href} variant={next ? 'primary' : 'secondary'} icon="plus">{c.start.action}</LinkButton> : null}
        </div>
      </section>
    );
  }
  // Started: the whole column opens its home.
  return (
    <Link href={c.open.href as never} className={[styles.column, styles.cell].join(' ')} aria-labelledby={id}>
      <div className={styles.columnHead}>
        <span className={styles.tile} aria-hidden="true"><Icon name={c.icon} size={18} /></span>
        <h3 id={id} className={styles.columnTitle}>{c.label}</h3>
      </div>
      {failed ? <p className={styles.problem}>could not be read</p> : (
        <p className={styles.figureLine}>
          <span className={styles.figure}>{c.figure === undefined ? '—' : count(c.figure)}</span>
          <span className={styles.detail}>{c.read.data === undefined ? null : c.detail}</span>
        </p>
      )}
      <span className={styles.open}>{c.open.label}<Icon name="arrowRight" size={14} /></span>
    </Link>
  );
}
