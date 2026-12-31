'use client';

// The organisation as it stands, on Home (rebuilt 8 Dec 2026): its measures against their targets, or its figures at a
// glance where it has none; the systems Silo reads, each with how it stands; and, until it is set up, the steps that set
// it up, the next one marked with the button that does it. Every figure is a read the person may make; a part whose read
// they may not make is not shown, and one whose read failed says so rather than showing a nought.

import Link from 'next/link';
import type { ReactNode } from 'react';
import type { Output } from '../../api/client.api.ts';
import { LinkButton } from '../../components/button.component.tsx';
import { Icon, type IconName } from '../../components/icon.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { usePermit, useQuery, type QueryResult } from '../../data/query.data.ts';
import { useUnseenTypes } from '../../hooks/vocabulary.hook.ts';
import { connectionHref } from '../../navigation/links.navigation.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { metricValue, targetWords } from '../ontology/metricWords.view.ts';
import styles from './home.view.module.css';

type Connection = Output<'listConnections'>['connections'][number];

const count = (n: number) => n.toLocaleString('en-GB');

// ----------------------------------------------------------------------------- the reads

export interface Estate {
  connections: QueryResult<Output<'listConnections'>> | undefined;
  vocabulary: QueryResult<Output<'readVocabulary'>> | undefined;
  members: QueryResult<Output<'listMembers'>> | undefined;
  apps: QueryResult<Output<'listApps'>> | undefined;
  /** The organisation's systems, less those revoked; undefined until read or where they may not be read. */
  held: Connection[] | undefined;
  live: number;
  halted: number;
  /** ENG-818: live systems that stopped answering Silo's light checks. */
  silent: Connection[];
  /** The steps that set Silo up, in order, as far as the person may see them. */
  steps: Step[];
  /** Every step the person can see is done (or none could be read yet). */
  setUp: boolean;
}

export interface Step {
  id: 'connect' | 'model' | 'people' | 'app' | 'ask';
  icon: IconName;
  title: string;
  copy: string;
  action: string;
  href: string;
  /** Known to be done; undefined while its read is under way, or where it could not be read. */
  done: boolean | undefined;
  /** Its read has answered, or failed: the page can be laid out. */
  settled: boolean;
  /** Why it cannot be taken yet, where it waits on another. */
  waitsOn?: string | undefined;
}

export function useEstate(): Estate {
  const can = {
    connections: usePermit('listConnections').allowed,
    ontology: usePermit('readVocabulary').allowed,
    people: usePermit('listMembers').allowed,
    apps: usePermit('listApps').allowed,
  };
  const connections = useQuery('listConnections', can.connections === true ? { query: { limit: 500 } } : null, { staleMs: 60_000, refreshMs: 120_000 });
  const vocabulary = useQuery('readVocabulary', can.ontology === true ? { query: {} } : null, { staleMs: 5 * 60_000 });
  const members = useQuery('listMembers', can.people === true ? { query: { limit: 500 } } : null, { staleMs: 60_000 });
  const apps = useQuery('listApps', can.apps === true ? { query: { filter: 'published', limit: 200 } } : null, { staleMs: 60_000 });
  const unseen = useUnseenTypes();
  // ENG-781: someone who does not run the organisation (they may not list its members) gets their own first steps: asking,
  // and an app of their own; connecting only while nothing is connected for them to use.
  const runsIt = can.people === true;
  const threads = useQuery('listAskThreads', can.people === false ? { query: { limit: 1 } } : null, { staleMs: 60_000 });

  const held = connections.data?.connections.filter((c) => c.status !== 'revoked');
  // ENG-818: a system that stopped answering is not live, whatever its status.
  const silent = held?.filter((c) => c.status === 'active' && c.notAnswering !== null) ?? [];
  const live = held?.filter((c) => c.status === 'active' && c.notAnswering === null).length ?? 0;
  const halted = held?.filter((c) => c.status === 'halted').length ?? 0;
  const types = vocabulary.data?.objectTypes.length;
  const active = members.data?.members.filter((m) => m.status === 'active').length;
  const invited = members.data?.members.filter((m) => m.status === 'invited').length;
  const steps: Step[] = [];
  // ENG-751: connecting a system is the whole of it. Silo makes its object types and links it to the other systems on its
  // own (C.H.A.O.S), so there is no separate step to model the organisation: until a type exists, connecting is not done.
  if (!runsIt && can.people === false) {
    steps.push({
      id: 'ask', icon: 'ask', title: 'Ask your first question', action: 'Ask Silo', href: '/ask/',
      copy: types !== undefined && types > 0
        ? 'Ask about your organisation\'s records in plain words. Silo shows how it worked each answer out, and what it read.'
        : unseen ? 'Your organisation\'s systems are connected, but none is given to you yet: ask whoever connected them, or a super admin.'
          : 'Once a system is connected and given to you, ask about its records in plain words.',
      done: threads.data === undefined ? undefined : threads.data.threads.length > 0, settled: threads.data !== undefined || threads.status === 'error',
    });
  }
  if (can.connections === true && (runsIt || (types !== undefined && types === 0 && !unseen))) {
    const modelled = types === undefined ? undefined : types > 0;
    steps.push({
      id: 'connect', icon: 'plug', title: 'Connect a system', action: held !== undefined && held.length > 0 ? 'See your systems' : 'Add a connection',
      href: held !== undefined && held.length > 0 ? '/connect/connections/' : '/connect/connections/?new=1',
      copy: held !== undefined && held.length > 0 && modelled === false
        ? (live === 0 ? 'Finish connecting it: once it is live, Silo models it and links it to your other systems on its own.'
          : unseen ? 'Your organisation has a model, from systems you have no access to yet: ask a connection\'s owner for access.'
            : 'Silo is modelling it and finding how it links to your other systems: its page says how far it has got.')
        : 'Connect the systems your organisation runs on, such as its ERP, CRM or spreadsheets. Silo models each one and finds how it links to the rest, on its own.',
      done: held === undefined ? undefined : held.length === 0 ? false : can.ontology !== true ? true : modelled,
      settled: (held !== undefined || connections.status === 'error') && (can.ontology !== true || types !== undefined || vocabulary.status === 'error'),
    });
  }
  if (can.people === true) {
    steps.push({
      id: 'people', icon: 'people', title: 'Invite your team', action: 'Invite people', href: '/settings/people/?new=1',
      copy: 'Give people seats and roles. Each person sees only what their permissions allow.',
      done: active === undefined || invited === undefined ? undefined : active > 1 || invited > 0, settled: members.data !== undefined || members.status === 'error',
    });
  }
  if (can.apps !== false) {
    steps.push({
      id: 'app', icon: 'studio', title: 'Build an app', action: 'Create an app', href: '/studio/apps/?new=1',
      copy: 'Put the objects, figures and Actions a team needs on one screen. Silo can draft it from a sentence.',
      done: apps.data === undefined ? undefined : apps.data.apps.length > 0, settled: apps.data !== undefined || apps.status === 'error',
    });
  }
  const setUp = steps.every((s) => s.done !== false);
  return {
    connections: can.connections === true ? connections : undefined,
    vocabulary: can.ontology === true ? vocabulary : undefined,
    members: can.people === true ? members : undefined,
    apps: can.apps === true ? apps : undefined,
    held, live, halted, silent, steps, setUp,
  };
}

// ----------------------------------------------------------------------------- live: how the systems stand, in the header

export function Live({ estate }: { estate: Estate }) {
  const { held, live, halted, silent } = estate;
  if (held === undefined) return null;
  const latest = held.map((c) => c.lastHealthyAt).filter((t): t is string => t !== null).sort().at(-1);
  const since = silent.map((c) => c.notAnswering!.since).sort()[0];
  const tone = halted > 0 || silent.length > 0 ? 'danger' : held.length === 0 || live < held.length ? 'warn' : 'ok';
  const words = held.length === 0 ? 'No systems connected yet'
    : halted > 0 ? `${count(halted)} of ${count(held.length)} ${held.length === 1 ? 'system' : 'systems'} halted`
      // ENG-818: a system that stopped answering is said, by name where it is one, within minutes.
      : silent.length > 0 ? (silent.length === 1 ? `${silent[0]!.name} is not answering` : `${count(silent.length)} systems are not answering`)
      : live === held.length ? `${held.length === 1 ? 'Your system is' : held.length === 2 ? 'Both systems' : `All ${count(live)} systems`} live`
        : `${count(live)} of ${count(held.length)} systems live`;
  return (
    <Link href="/connect/connections/" className={styles.live} data-tone={tone}>
      <span className={styles.pulse} aria-hidden="true" />
      <span>{words}</span>
      {since !== undefined ? <span className={styles.liveWhen}>since <Time value={since} exact /></span>
        : latest !== undefined ? <span className={styles.liveWhen}>checked <Time value={latest} /></span> : null}
    </Link>
  );
}

// ----------------------------------------------------------------------------- measures, or the figures at a glance

export function Measures({ estate }: { estate: Estate }) {
  const canMeasure = usePermit('measureOntologyMetrics').allowed;
  const metrics = useQuery('measureOntologyMetrics', canMeasure === true ? { body: {} } : null, { refreshMs: 300_000, staleMs: 120_000 });
  const measured = metrics.data?.measured ?? [];
  if (measured.length > 0) {
    const off = measured.filter((m) => m.meets === false).length;
    return (
      <section className={styles.card} aria-labelledby="home-measures">
        <div className={styles.cardHead}>
          <h2 id="home-measures" className={styles.cardTitle}>Measures</h2>
          <span className={styles.cardNote}>{off > 0 ? `${count(off)} off target` : 'All on target'}</span>
        </div>
        <ul className={styles.measures}>
          {measured.slice(0, 6).map((m) => (
            <li key={m.metricId}>
              <Link href={hrefWith('/ontology/metrics/', { metric: m.metricId }) as never} className={styles.measure}>
                <span className={styles.measureName}>{m.displayName}</span>
                <span className={styles.measureValue}>{metricValue(m.value, m.unit)}</span>
                <span className={styles.measureTarget} data-tone={m.meets === false ? 'warn' : m.meets === true ? 'ok' : 'neutral'}>
                  {targetWords(m, m.meets) ?? 'No target set'}
                </span>
              </Link>
            </li>
          ))}
        </ul>
        <div className={styles.cardFoot}>
          <span />
          <nav className={styles.footLinks} aria-label="Measures"><Link href="/ontology/metrics/">Every metric</Link></nav>
        </div>
      </section>
    );
  }
  return <Glance estate={estate} />;
}

/** The organisation's figures where it has no measures yet: each opening its home. */
function Glance({ estate }: { estate: Estate }) {
  const figure = (read: QueryResult<unknown> | undefined, n: number | undefined): ReactNode =>
    read === undefined ? null : read.status === 'error' && read.data === undefined ? <span className={styles.problem}>could not be read</span> : n === undefined ? '—' : count(n);
  const cells: { label: string; value: ReactNode; detail: string; href: string; icon: IconName }[] = [];
  if (estate.connections !== undefined) {
    cells.push({ label: 'Systems live', value: figure(estate.connections, estate.held === undefined ? undefined : estate.live), href: '/connect/connections/', icon: 'plug',
      detail: estate.halted > 0 ? `${count(estate.halted)} halted` : `${count(estate.held?.length ?? 0)} connected` });
  }
  if (estate.vocabulary !== undefined) {
    const types = estate.vocabulary.data?.objectTypes.length;
    cells.push({ label: 'Kinds of thing', value: figure(estate.vocabulary, types), href: '/ontology/model/', icon: 'ontology',
      detail: `${count(estate.vocabulary.data?.linkTypes.length ?? 0)} links between them` });
  }
  if (estate.members !== undefined) {
    const members = estate.members.data?.members ?? [];
    cells.push({ label: 'People', value: figure(estate.members, estate.members.data === undefined ? undefined : members.filter((m) => m.status === 'active').length),
      href: '/settings/people/', icon: 'people', detail: `${count(members.filter((m) => m.status === 'invited').length)} invited` });
  }
  if (estate.apps !== undefined) {
    cells.push({ label: 'Published apps', value: figure(estate.apps, estate.apps.data?.apps.length), href: '/studio/apps/', icon: 'studio', detail: 'for your organisation' });
  }
  if (cells.length === 0) return null;
  return (
    <section className={styles.card} aria-labelledby="home-glance">
      <div className={styles.cardHead}>
        <h2 id="home-glance" className={styles.cardTitle}>Your organisation at a glance</h2>
      </div>
      <dl className={styles.glance} data-count={cells.length}>
        {cells.map((c) => (
          <Link key={c.label} href={c.href as never} className={styles.glanceCell}>
            <dt><Icon name={c.icon} size={14} />{c.label}</dt>
            <dd className={styles.glanceValue}>{c.value}</dd>
            <dd className={styles.glanceDetail}>{c.detail}</dd>
          </Link>
        ))}
      </dl>
    </section>
  );
}

// ----------------------------------------------------------------------------- the systems

const STANDING: Record<string, { words: string; tone: 'ok' | 'warn' | 'danger' | 'neutral' }> = {
  active: { words: 'Live', tone: 'ok' }, halted: { words: 'Halted', tone: 'danger' }, draft: { words: 'Not yet tested', tone: 'neutral' },
  probing: { words: 'Being tested', tone: 'warn' }, verified: { words: 'Tested, not yet live', tone: 'warn' },
};
const ORDER: Record<string, number> = { halted: 0, probing: 1, verified: 2, draft: 3, active: 4 };

// ENG-855: where nothing is connected yet, a drawing rather than made-up rows (Silo connects to any system, not a list of
// kinds): Silo in the middle, empty sockets round it on links that flow towards it, still for people who ask for less
// motion.
const SOCKETS = [[30, 40], [58, 100], [190, 34], [168, 102], [124, 12]] as const;
const HUB = [110, 60] as const;

function NothingConnected() {
  return (
    <div className={styles.nothing}>
      <svg className={styles.nothingArt} viewBox="0 0 220 120" aria-hidden="true" focusable="false">
        {SOCKETS.map(([x, y], i) => {
          // From the socket's edge to the hub's, so the dashes run in the gap between them.
          const [dx, dy] = [HUB[0] - x, HUB[1] - y];
          const length = Math.hypot(dx, dy);
          const [ux, uy] = [dx / length, dy / length];
          return (
            <line key={`l${i}`} className={styles.nothingLink} style={{ animationDelay: `${-i * 0.37}s` }}
              x1={x + ux * 11} y1={y + uy * 11} x2={HUB[0] - ux * 19} y2={HUB[1] - uy * 19} />
          );
        })}
        <circle className={styles.nothingHalo} cx={HUB[0]} cy={HUB[1]} r={24} />
        <circle className={styles.nothingHub} cx={HUB[0]} cy={HUB[1]} r={14} />
        <circle className={styles.nothingHubCore} cx={HUB[0]} cy={HUB[1]} r={4.5} />
        {SOCKETS.map(([x, y], i) => (
          <g key={`s${i}`} className={styles.nothingSocket} style={{ animationDelay: `${i * 0.6}s` }}>
            <circle cx={x} cy={y} r={9} />
            <path d={`M${x - 3} ${y}h6M${x} ${y - 3}v6`} />
          </g>
        ))}
      </svg>
      <p className={styles.nothingTitle}>Nothing connected yet</p>
      <p className={styles.nothingText}>Silo connects to any system: an app with an API, a database, or files. Each one appears here with how it stands.</p>
    </div>
  );
}

export function Systems({ estate }: { estate: Estate }) {
  const read = estate.connections;
  if (read === undefined) return null;
  const held = [...(estate.held ?? [])].sort((a, b) => (ORDER[a.status] ?? 5) - (ORDER[b.status] ?? 5) || a.name.localeCompare(b.name));
  return (
    <section className={[styles.card, styles.systems].join(' ')} aria-labelledby="home-systems">
      <div className={styles.cardHead}>
        <h2 id="home-systems" className={styles.cardTitle}>Systems{held.length > 0 ? <span className={styles.count}>{held.length}</span> : null}</h2>
        <Link href="/connect/connections/?new=1" className={styles.cardAction}><Icon name="plus" size={13} />Connect</Link>
      </div>
      <div className={styles.cardBody}>
        {read.data === undefined ? (
          <p className={styles.quiet}>{read.status === 'error' ? 'Your systems could not be read.' : 'Reading your systems…'}</p>
        ) : held.length === 0 ? <NothingConnected /> : (
          <ul className={styles.systemList} aria-label="Systems">
            {held.map((c) => {
              const standing = c.status === 'active' && c.notAnswering !== null ? { words: 'Not answering', tone: 'danger' as const }
                : STANDING[c.status] ?? { words: c.status, tone: 'neutral' as const };
              return (
                <li key={c.id}>
                  <Link href={connectionHref(c.id) as never} className={styles.system}>
                    <span className={styles.dot} data-tone={standing.tone} aria-hidden="true" />
                    <span className={styles.systemName}>{c.name}</span>
                    <span className={styles.systemWhat}>{c.writesEnabled ? 'Reads and writes' : 'Reads'}</span>
                    <span className={styles.systemState} data-tone={standing.tone}>
                      {c.status === 'active' && c.notAnswering !== null ? <>Not answering since <Time value={c.notAnswering.since} exact /></>
                        : c.status === 'active' && c.lastHealthyAt !== null ? <Time value={c.lastHealthyAt} /> : standing.words}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

// ----------------------------------------------------------------------------- setting up

export function Setup({ estate, large }: { estate: Estate; large: boolean }) {
  const { steps } = estate;
  const done = steps.filter((s) => s.done === true).length;
  const next = steps.find((s) => s.done === false && s.waitsOn === undefined)?.id;
  return (
    <section className={[styles.card, large ? styles.setupLarge : styles.setup].join(' ')} aria-labelledby="home-setup">
      <div className={styles.cardHead}>
        <h2 id="home-setup" className={styles.cardTitle}>{steps.some((s) => s.id === 'ask') ? 'Get started' : 'Set up Silo'}</h2>
        <span className={styles.cardNote}><span className={styles.mono}>{done} of {steps.length}</span> done</span>
      </div>
      <div className={styles.progress} aria-hidden="true">{steps.map((s) => <span key={s.id} data-done={s.done === true ? '' : undefined} />)}</div>
      <ol className={styles.steps}>
        {steps.map((s, i) => (
          <li key={s.id} className={styles.step} data-state={s.done === true ? 'done' : s.id === next ? 'next' : 'waiting'}>
            <span className={styles.stepMark} aria-hidden="true">{s.done === true ? <Icon name="check" size={13} /> : i + 1}</span>
            <span className={styles.stepText}>
              <span className={styles.stepTitle}>{s.title}{s.done === true ? <span className="visually-hidden"> (done)</span> : null}</span>
              {large || s.id === next ? <span className={styles.stepCopy}>{s.waitsOn ?? s.copy}</span> : null}
            </span>
            {s.done === false && s.waitsOn === undefined ? (
              <LinkButton href={s.href} size="sm" variant={s.id === next ? 'primary' : 'secondary'} icon={s.id === next ? 'arrowRight' : undefined} className={styles.stepAction}>{s.action}</LinkButton>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
