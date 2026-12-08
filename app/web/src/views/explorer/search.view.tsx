'use client';

// Search across every type (spec 34.1, 33.5; a results workspace since D337, Tommy chose it):
// the same typed, unmetered search as the search palette, pushed down to each source on titles,
// bounded per source, or read from the Object Index where enabled. The page fills the window:
// - a large search box, and how the answer was read (live in each source, or the index as last
//   refreshed: never presented as live);
// - one line on coverage (how many sources were searched, how many not), opening to say which
//   could not be and why; a count is a lower bound where one of its sources was not searched;
// - a column of types, each with its matches (exact or at least), ticked to narrow the results,
//   and the types and properties whose names match;
// - the matches in a dense table (title, type, where it was found, how fresh), the one chosen
//   previewed beside it without leaving; arrow keys move, Enter opens.
// Before anything is typed: recent searches (kept in this browser) and how search works. With no
// type the person may see, the way to the first ones, as Object types shows it.
// What is shown lives in the address (?q=, ?types=, ?o=), so a search can be linked to.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Checkbox } from '../../components/field.component.tsx';
import type { Output } from '../../api/client.api.ts';
import { Button, IconButton, LinkButton } from '../../components/button.component.tsx';
import { Icon, type IconName } from '../../components/icon.component.tsx';
import { Page } from '../../components/page.component.tsx';
import { SearchInput } from '../../components/search.component.tsx';
import { EmptyState, ErrorMessage, Loading } from '../../components/states.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useBlocked, useQuery } from '../../data/query.data.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { useVocabulary, type Vocabulary } from '../../hooks/vocabulary.hook.ts';
import { useTypeSources } from '../../hooks/typeSource.hook.ts';
import { hitHref, typeHref } from '../../navigation/links.navigation.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { formatNumber, plural } from '../../utils/format.util.ts';
import { ObjectPanel, type ObjectAddress } from './object.view.tsx';
import styles from './search.view.module.css';
import { Start } from './types.view.tsx';

type Reply = Output<'searchObjects'>;
type Hit = Reply['results'][number];
type Names = Output<'searchVocabulary'>['hits'];

/** Matches each source is asked for at most; more is refused for that source. */
const PER_SOURCE = 25;

const WHY: Record<Reply['notSearched'][number]['reason'], string> = {
  no_access: 'You have no access to it', withheld: 'Its titles are withheld from you', no_search_capability: 'It cannot search by title, and holds too many records to read through',
  not_mappable: 'Its title is not a field it can filter on', over_bound: `More than ${PER_SOURCE} matches: narrow the search`, source_unreachable: 'It did not answer',
};

/** D402: why a system's text was not searched. */
const WHY_TEXT: Record<Reply['notSearched'][number]['reason'], string> = {
  ...WHY, withheld: 'Its text is withheld from you', no_search_capability: 'It cannot search the words in its text', not_mappable: 'Its text is not a field it can search',
};
type Missed = Reply['notSearched'][number];
/** A gap in the count: a title not searched, or a text search cut short; a system that cannot search its text is said apart. */
const isGap = (m: Missed) => m.in === 'title' || m.reason === 'over_bound' || m.reason === 'source_unreachable';
const MATCHED: Record<Hit['found'], string> = { title: 'Title', text: 'Its text', meaning: 'Meaning' };

const HOW: Record<Reply['method'], string> = { federated: 'Searched live in each source', index: 'Read from the Object Index', mixed: 'Live in the sources, and from the Object Index' };

const keyOf = (hit: Hit): string => `${hit.objectTypeId}:${hit.identifier}`;
const addressOf = (hit: Hit): ObjectAddress => {
  const source = hit.sources[0];
  return source === undefined ? { objectTypeId: hit.objectTypeId, objectId: hit.identifier }
    : { objectTypeId: hit.objectTypeId, connectionId: source.connectionId, reference: hit.identifier };
};

// ----------------------------------------------------------------------------- recent searches

const RECENT_KEY = 'silo.search.recent';

/** The last searches made here, newest first (a convenience, kept in this browser only). */
function useRecent(): [string[], (text: string) => void, (text: string) => void] {
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => {
    try {
      const kept = window.localStorage.getItem(RECENT_KEY);
      setRecent(kept === null ? [] : (JSON.parse(kept) as string[]).filter((x) => typeof x === 'string').slice(0, 8));
    } catch {
      setRecent([]);
    }
  }, []);
  const keep = (next: string[]) => {
    setRecent(next);
    try {
      window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch {
      // A convenience only.
    }
  };
  return [
    recent,
    (text) => keep([text, ...recent.filter((x) => x.toLowerCase() !== text.toLowerCase())].slice(0, 8)),
    (text) => keep(recent.filter((x) => x !== text)),
  ];
}

// ----------------------------------------------------------------------------- before a search

const HOW_IT_WORKS: readonly { icon: IconName; title: string; copy: string }[] = [
  { icon: 'search', title: 'By title and text, in every system', copy: `Each source is searched where it is, by title and by the words in its text where it can search them, up to ${PER_SOURCE} matches a source, or the Object Index where one is kept.` },
  { icon: 'filter', title: 'Narrow by type', copy: 'Tick types on the left to see only theirs. Each says how many it matched, and whether that is exact.' },
  { icon: 'panelRight', title: 'Preview without leaving', copy: 'Choose a match to see its values and the system each came from. Open goes to its page.' },
  { icon: 'keyboard', title: 'From anywhere', copy: 'Press / or ⌘K on any page to search pages, settings and objects at once.' },
];

function Idle({ recent, onPick, onForget }: { recent: string[]; onPick: (text: string) => void; onForget: (text: string) => void }) {
  return (
    <div className={styles.idle}>
      {recent.length > 0 ? (
        <div className={styles.recent}>
          <h2 className={styles.label}>Recent searches</h2>
          <ul className={styles.recentList}>
            {recent.map((r) => (
              <li key={r} className={styles.recentItem}>
                <button type="button" className={styles.recentText} onClick={() => onPick(r)}><Icon name="clock" size={14} />{r}</button>
                <IconButton label={`Forget “${r}”`} icon="close" size="sm" onClick={() => onForget(r)} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <ul className={styles.tips} aria-label="How search works">
        {HOW_IT_WORKS.map((t) => (
          <li key={t.title} className={styles.tip}>
            <span className={styles.tipBody}>
              <span className={styles.tipIcon} aria-hidden="true"><Icon name={t.icon} size={20} /></span>
              <span className={styles.tipTitle}>{t.title}</span>
              <span className={styles.tipCopy}>{t.copy}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ----------------------------------------------------------------------------- the types column

function Types({ vocabulary, reply, only, onToggle, onAll, names }: {
  vocabulary: Vocabulary; reply: Reply | undefined; only: Set<string>; onToggle: (typeId: string) => void; onAll: () => void; names: Names | undefined;
}) {
  const groups = new Map((reply?.groups ?? []).map((g) => [g.objectTypeId, g]));
  const sources = useTypeSources(vocabulary);
  const total = reply?.results.length;
  const types = [...vocabulary.objectTypes].sort((a, b) => {
    const na = groups.get(a.id)?.count ?? 0;
    const nb = groups.get(b.id)?.count ?? 0;
    return nb - na || a.pluralName.localeCompare(b.pluralName);
  });
  const missed = new Set((reply?.notSearched ?? []).filter(isGap).map((m) => m.objectTypeId));
  const searchedTypes = new Set((reply?.searched ?? []).map((m) => m.objectTypeId));
  const answeredTypes = new Set((reply?.groups ?? []).filter((g) => g.route === 'index').map((g) => g.objectTypeId));
  return (
    <aside className={styles.side} aria-label="Narrow by type">
      <h2 className={styles.label}>Types</h2>
      <ul className={styles.typeList}>
        <li>
          <label className={styles.typeRow}>
            <input type="checkbox" checked={only.size === 0} onChange={onAll} />
            <span className={styles.typeName}>All types</span>
            {total !== undefined ? <span className={styles.typeCount}>{formatNumber(total)}</span> : null}
          </label>
        </li>
        {types.map((t) => {
          const group = groups.get(t.id);
          const count = group === undefined ? (reply === undefined ? undefined : 0) : group.count;
          return (
            <li key={t.id}>
              <label className={styles.typeRow} data-none={count === 0 ? '' : undefined}>
                <input type="checkbox" checked={only.has(t.id)} onChange={() => onToggle(t.id)} />
                <span className={styles.typeName}>{sources.nameOf(t)}</span>
                {count === undefined ? null : !searchedTypes.has(t.id) && !answeredTypes.has(t.id) && missed.has(t.id) ? (
                  <span className={styles.typeCount} title="Not searched: see why above">—</span>
                ) : (
                  <span className={styles.typeCount} title={(group !== undefined && !group.exact) || missed.has(t.id) ? 'At least: a source of this type was not searched or stopped at its bound' : undefined}>
                    {(group !== undefined && !group.exact) || missed.has(t.id) ? '≥' : ''}{formatNumber(count)}
                  </span>
                )}
              </label>
            </li>
          );
        })}
      </ul>
      {names !== undefined && names.length > 0 ? (
        <>
          <h2 className={styles.label}>Types and properties</h2>
          <ul className={styles.nameList}>
            {names.map((h) => {
              const typeId = h.kind === 'object_type' ? h.id : h.objectTypeId;
              const owner = h.kind !== 'object_type' && h.objectTypeId !== null ? vocabulary.objectTypes.find((t) => t.id === h.objectTypeId) : undefined;
              return (
                <li key={`${h.kind}:${h.id}`}>
                  {typeId !== null ? (
                    <Link href={typeHref(typeId) as never} className={styles.nameLink}>
                      <Icon name={h.kind === 'object_type' ? 'object' : 'table'} size={14} />
                      <span className={styles.nameText}>{h.displayName}</span>
                      <span className={styles.nameKind}>{h.kind === 'object_type' ? 'type' : owner === undefined ? h.kind.replace('_', ' ') : `in ${owner.pluralName}`}</span>
                    </Link>
                  ) : (
                    <span className={styles.nameLink}><Icon name="table" size={14} /><span className={styles.nameText}>{h.displayName}</span><span className={styles.nameKind}>{h.kind.replace('_', ' ')}</span></span>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </aside>
  );
}

// ----------------------------------------------------------------------------- coverage

function NotSearched({ reply }: { reply: Reply }) {
  const { lookup } = useVocabulary();
  return (
    <table className={styles.missed} aria-label="Not searched">
      <thead><tr><th scope="col">Type</th><th scope="col">System</th><th scope="col">Searched for</th><th scope="col">Why not</th></tr></thead>
      <tbody>
        {reply.notSearched.map((m) => (
          <tr key={`${m.objectTypeId}:${m.connectionId ?? ''}:${m.sourceObject ?? ''}:${m.reason}:${m.in}`}>
            <td>{lookup?.typeName(m.objectTypeId, true) ?? 'A type'}</td>
            <td className={styles.mono}>{m.sourceObject ?? 'Every system'}</td>
            <td>{m.in === 'title' ? 'Titles' : 'Words in its text'}</td>
            <td>{m.in === 'title' ? WHY[m.reason] : WHY_TEXT[m.reason]}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Coverage({ reply }: { reply: Reply }) {
  const [open, setOpen] = useState(false);
  const sources = new Set(reply.searched.map((s) => `${s.connectionId}:${s.sourceObject}`)).size;
  const indexed = reply.groups.filter((g) => g.route === 'index').length;
  const missed = reply.notSearched.filter(isGap).length;
  const noText = new Set(reply.notSearched.filter((m) => !isGap(m)).map((m) => `${m.connectionId ?? m.objectTypeId}:${m.sourceObject ?? ''}`)).size;
  const scanned = new Set(reply.searched.filter((s) => s.scanned === true).map((s) => `${s.connectionId}:${s.sourceObject}`)).size;
  const read = [sources > 0 || indexed === 0 ? `${plural(sources, 'source')} searched live${scanned > 0 ? ` (${scanned} by reading their titles, as ${scanned === 1 ? 'it cannot' : 'they cannot'} search by title)` : ''}` : undefined, indexed > 0 ? `${plural(indexed, 'type')} from the Object Index` : undefined]
    .filter(Boolean).join(' · ');
  const textNote = noText > 0 ? ` · ${plural(noText, 'source')} cannot search ${noText === 1 ? 'its' : 'their'} text, so ${noText === 1 ? 'it was' : 'they were'} searched by title` : '';
  return (
    <div className={styles.coverage} data-missed={missed > 0 ? '' : undefined}>
      {missed === 0 ? (
        noText === 0 ? <p className={styles.coverageLine}><Icon name="check" size={14} /><span>{read}; nothing was left out</span></p>
          : (
            <button type="button" className={styles.coverageLine} aria-expanded={open} onClick={() => setOpen(!open)}>
              <Icon name="check" size={14} /><span>{read}{textNote}</span><Icon name={open ? 'chevronUp' : 'chevronDown'} size={14} />
            </button>
          )
      ) : (
        <button type="button" className={styles.coverageLine} aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="warning" size={14} />
          <span>{read} · {plural(missed, 'source')} not searched: a count marked ≥ is a lower bound{textNote}</span>
          <Icon name={open ? 'chevronUp' : 'chevronDown'} size={14} />
        </button>
      )}
      {open && (missed > 0 || noText > 0) ? <NotSearched reply={reply} /> : null}
    </div>
  );
}

// ----------------------------------------------------------------------------- the matches

function Results({ hits, vocabulary, selected, onSelect }: { hits: Hit[]; vocabulary: Vocabulary; selected: string | undefined; onSelect: (hit: Hit) => void }) {
  const router = useRouter();
  const body = useRef<HTMLTableSectionElement | null>(null);
  const at = hits.findIndex((h) => keyOf(h) === selected);
  const onKeyDown = (event: KeyboardEvent) => {
    if (hits.length === 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = hits[Math.min(hits.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1)))]!;
      onSelect(next);
      body.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(keyOf(next))}"]`)?.scrollIntoView({ block: 'nearest' });
    }
    if (event.key === 'Enter' && at >= 0) router.push(hitHref(hits[at]!) as never);
  };
  return (
    <div className={styles.tableScroll} tabIndex={0} onKeyDown={onKeyDown} aria-label="Matches: arrow keys move, Enter opens">
      <table className={styles.table} aria-label="Matches">
        <thead>
          <tr><th scope="col">Title</th><th scope="col">Type</th><th scope="col">Matched</th><th scope="col">Found in</th><th scope="col">Read</th></tr>
        </thead>
        <tbody ref={body}>
          {hits.map((hit) => {
            const type = vocabulary.objectTypes.find((t) => t.id === hit.objectTypeId);
            return (
              <tr key={keyOf(hit)} data-key={keyOf(hit)} aria-selected={selected === keyOf(hit)} className={styles.row} onClick={() => onSelect(hit)}
                onDoubleClick={() => router.push(hitHref(hit) as never)}>
                <th scope="row">
                  <button type="button" className={styles.title} data-untitled={hit.title === null ? '' : undefined}
                    onClick={(e) => { e.stopPropagation(); onSelect(hit); }}>
                    {hit.title ?? `${type?.displayName ?? 'Object'} ${hit.identifier}`}
                  </button>
                </th>
                <td><span className={styles.type}><Icon name="object" size={13} />{type?.displayName ?? 'Object'}</span></td>
                <td className={styles.muted}>{MATCHED[hit.found]}</td>
                <td className={styles.mono}>{hit.sources.length === 0 ? 'Object Index' : hit.sources.map((s) => s.sourceObject).join(', ')}</td>
                <td className={styles.muted}>{hit.refreshedAt === null ? 'Live' : <>Index, <Time value={hit.refreshedAt} /></>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ----------------------------------------------------------------------------- the page

export function Search() {
  const vocabulary = useVocabulary();
  const v = vocabulary.data;
  const [params, set] = useParams();
  const q = params.get('q') ?? '';
  const text = q.trim();
  const only = new Set((params.get('types') ?? '').split(',').filter(Boolean));
  const selected = params.get('o') ?? undefined;
  const [recent, remember, forget] = useRecent();
  const blocked = useBlocked('searchObjects');
  const asking = text.length >= 1 && blocked === undefined && v !== undefined && v.objectTypes.length > 0;
  // D389: by meaning, for types an Object Index holds for it.
  const meaning = params.get('by') === 'meaning';
  // D402, one box: titles and the words in each record's text, at once.
  const objects = useQuery('searchObjects', asking ? { body: { text, surface: 'explorer', meaning, inText: true } } : null, { keepPrevious: true });
  const names = useQuery('searchVocabulary', asking ? { body: { text, limit: 10, surface: 'explorer' } } : null, { keepPrevious: true });
  const reply = asking ? objects.data : undefined;
  const latest = useRef('');
  useEffect(() => {
    if (reply !== undefined && !objects.previous && text !== '' && latest.current !== text) {
      latest.current = text;
      remember(text);
    }
  }, [reply, objects.previous, text]);
  usePageContext({ scope: { kind: 'page', page: 'explorer' }, scopeLabel: 'Search', status: reply === undefined ? undefined : HOW[reply.method] });

  const shown = reply === undefined ? [] : only.size === 0 ? reply.results : reply.results.filter((r) => only.has(r.objectTypeId));
  const chosen = selected === undefined ? undefined : reply?.results.find((r) => keyOf(r) === selected);
  const chosenType = chosen === undefined ? undefined : v?.objectTypes.find((t) => t.id === chosen.objectTypeId);
  const setQuery = (next: string) => set({ q: next === '' ? undefined : next, o: undefined }, { push: false });
  const toggle = (typeId: string) => {
    const next = new Set(only);
    if (next.has(typeId)) next.delete(typeId);
    else next.add(typeId);
    set({ types: next.size === 0 ? undefined : [...next].join(','), o: undefined });
  };
  const inexact = reply !== undefined && (reply.notSearched.some(isGap) || reply.groups.some((g) => !g.exact));

  const description = 'Find any object by its title or the words in its text, in every system at once. No AI is used unless you search by meaning, and it costs nothing.';
  if (v !== undefined && v.objectTypes.length === 0) {
    return (
      <Page title="Search" description={description} crumbs={[{ label: 'Explore', href: '/explorer/types/' }]} width="full" fill>
        <Start title="Nothing to search yet" lead="Search finds objects in every system by their titles, and needs object types to search. There are none you may see yet: set up the first ones." />
      </Page>
    );
  }

  let main;
  if (blocked !== undefined) main = <EmptyState icon="lock" title="Search is not available to you">{blocked.message}</EmptyState>;
  else if (vocabulary.status === 'error' && v === undefined) main = <ErrorMessage error={vocabulary.error} onRetry={vocabulary.refetch} />;
  else if (text === '') main = <Idle recent={recent} onPick={setQuery} onForget={forget} />;
  else if (objects.status === 'error' && reply === undefined) main = <div className={styles.pad}><ErrorMessage error={objects.error} onRetry={objects.refetch} /></div>;
  else if (reply === undefined) main = <Loading label="Searching each source" />;
  else if (reply.results.length === 0 && reply.searched.length === 0 && reply.groups.every((g) => g.route !== 'index') && reply.notSearched.length > 0) {
    main = (
      <div className={styles.unsearched}>
        <div className={styles.unsearchedHead}>
          <span className={styles.noneIcon} aria-hidden="true"><Icon name="warning" size={22} /></span>
          <div>
            <p className={styles.noneTitle}>No system could be searched for “{text}”</p>
            <p className={styles.muted}>Search asks each source to filter on its objects’ titles where they are. None of these could: each is listed with why.</p>
          </div>
        </div>
        <NotSearched reply={reply} />
      </div>
    );
  } else if (shown.length === 0) {
    main = (
      <div className={styles.none}>
        <span className={styles.noneIcon} aria-hidden="true"><Icon name="search" size={22} /></span>
        <p className={styles.noneTitle}>Nothing matches “{text}”{only.size > 0 ? ' in the types ticked' : ''}</p>
        <p className={styles.muted}>
          {reply.notSearched.some(isGap) ? `In the systems that could be searched. ${plural(reply.notSearched.filter(isGap).length, 'source')} could not be: see why above. ` : ''}
          Try fewer letters, or browse a type in Object types.
        </p>
        <div className={styles.noneActions}>
          {only.size > 0 ? <Button size="sm" onClick={() => set({ types: undefined })}>Search every type</Button> : null}
          <LinkButton size="sm" href="/explorer/types/" icon="object">Object types</LinkButton>
        </div>
      </div>
    );
  } else main = v === undefined ? null : <Results hits={shown} vocabulary={v} selected={selected} onSelect={(hit) => set({ o: keyOf(hit) === selected ? undefined : keyOf(hit) })} />;

  return (
    <Page title="Search" description={description} crumbs={[{ label: 'Explore', href: '/explorer/types/' }]} width="full" fill>
      <div className={styles.workspace}>
        <div className={styles.bar}>
          <div className={styles.query}>
            <SearchInput label="Search objects" placeholder={meaning ? 'Describe what you are looking for' : 'Search every object by its title or its text'} value={q} onChange={setQuery} delayMs={300} size="lg" autoFocus={q === ''} />
          </div>
          <Checkbox label="By meaning" checked={meaning} onChange={(e) => set({ by: e.target.checked ? 'meaning' : undefined, o: undefined }, { push: false })}
            hint="Where an Object Index holds a type for it: what means the same, not only the same words." />
          <span className={styles.how}>
            {reply === undefined ? (text === '' ? '' : objects.fetching ? 'Searching…' : '')
              : <>{HOW[reply.method]}{reply.groups.some((g) => g.refreshedAt !== null) ? <>, index refreshed <Time value={reply.groups.find((g) => g.refreshedAt !== null)!.refreshedAt!} /></> : null}</>}
          </span>
        </div>
        {reply !== undefined ? <Coverage key={text} reply={reply} /> : null}
        <div className={[styles.body, chosen !== undefined ? styles.bodyPreview : ''].filter(Boolean).join(' ')}>
          {v !== undefined ? (
            <Types vocabulary={v} reply={reply} only={only} onToggle={toggle} onAll={() => set({ types: undefined, o: undefined })} names={asking ? names.data?.hits : undefined} />
          ) : <div className={styles.side} />}
          <section className={styles.main} aria-label={text === '' ? 'Search' : `Results for ${text}`}>{main}</section>
          {chosen !== undefined ? (
            <aside className={styles.preview} aria-label={`${chosen.title ?? chosen.identifier}, previewed`}>
              <div className={styles.previewHead}>
                <span className={styles.previewIcon} aria-hidden="true"><Icon name="object" size={16} /></span>
                <div className={styles.previewTitle}>
                  <span className={styles.previewName}>{chosen.title ?? `${chosenType?.displayName ?? 'Object'} ${chosen.identifier}`}</span>
                  <span className={styles.muted}>{chosenType?.displayName ?? 'Object'}</span>
                </div>
                <LinkButton size="sm" href={hitHref(chosen)} iconEnd="arrowRight">Open</LinkButton>
                <IconButton label="Close the preview" icon="close" size="sm" onClick={() => set({ o: undefined })} />
              </div>
              <div className={styles.previewBody}><ObjectPanel key={selected} address={addressOf(chosen)} openLink={false} /></div>
            </aside>
          ) : null}
        </div>
        <div className={styles.foot}>
          {reply === undefined ? <span>{v === undefined ? '' : `${plural(v.objectTypes.length, 'type')} to search`}</span> : reply.searched.length === 0 && reply.results.length === 0 ? <span>No system searched</span> : (
            <span>
              <span className={styles.figure}>{inexact ? '≥ ' : ''}{formatNumber(reply.results.length)}</span> {reply.results.length === 1 ? 'match' : 'matches'}
              {only.size > 0 ? ` · ${formatNumber(shown.length)} in the types ticked` : ''}
            </span>
          )}
          <span className={styles.muted}>Up to {PER_SOURCE} matches a source{reply !== undefined && text !== '' ? <> · <Link href="/explorer/types/">Browse by type</Link></> : null}</span>
        </div>
      </div>
    </Page>
  );
}
