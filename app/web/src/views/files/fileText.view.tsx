'use client';

// Files by their text (D313): a search over the documents a person may open, each with its best
// passages and the searched words marked; and a file's text read page by page, saying where it
// was read by OCR (so a word may be misread) and how sure the OCR was. What matched but the person
// may not open is never shown or counted.

import Link from 'next/link';
import { Fragment, useState, type ReactNode } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge, Marking } from '../../components/badge.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyState, ErrorMessage } from '../../components/states.component.tsx';
import { useData, useQuery } from '../../data/query.data.ts';
import { plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import styles from './files.view.module.css';

type Hit = Output<'searchFileText'>['results'][number];
type Text = Output<'getFileText'>;

const FORMATS: Record<string, string> = {
  pdf: 'PDF', docx: 'Word', pptx: 'PowerPoint', xlsx: 'Excel', eml: 'Email', msg: 'Outlook message', html: 'Web page', rtf: 'Rich text', txt: 'Text', image: 'Image',
};
const FAILURES: Record<string, string> = {
  encrypted: 'it is protected by a password', unreadable: 'it is damaged or not what its name says', doctype: 'it declares a document type, which Silo refuses',
  not_office: 'it is not a complete Office document', format: 'Silo does not read text from this kind of file', no_ocr: 'images are read by OCR, which this cell lacks',
  'ocr.timeout': 'the OCR took too long to read it', 'ocr.unreadable': 'the OCR could not read the image', 'extraction.error': 'it could not be read after several tries',
};

/** Text with the searched words marked, by their [start, end) places. */
export function Marked({ text, marks }: { text: string; marks: readonly (readonly [number, number])[] }) {
  const parts: ReactNode[] = [];
  let at = 0;
  [...marks].sort((a, b) => a[0] - b[0]).forEach(([a, b], i) => {
    if (a < at) return;
    if (a > at) parts.push(<Fragment key={`t${i}`}>{text.slice(at, a)}</Fragment>);
    parts.push(<mark key={`m${i}`} className={styles.mark}>{text.slice(a, b)}</mark>);
    at = b;
  });
  if (at < text.length) parts.push(<Fragment key="end">{text.slice(at)}</Fragment>);
  return <>{parts}</>;
}

const whereOf = (hit: Hit) => (hit.mediaSetId !== null ? hrefWith('/files/media/', { mediaSet: hit.mediaSetId }) : hrefWith('/files/all/', { file: hit.fileId }));

/** The files whose text holds every word of the query, that the person may open. */
export function FileTextResults({ q }: { q: string }) {
  const found = useQuery('searchFileText', { query: { q, match: 'all', limit: 20 } }, { keepPrevious: true });
  return (
    <QueryView query={found} what="The search" isEmpty={(d) => d.results.length === 0}
      empty={<EmptyState icon="search" title={found.data?.terms === 0 ? 'Nothing to search for' : 'No file you can open says that'}>
        {found.data?.terms === 0 ? 'Search for words of two letters or more.' : 'Every word must be in the file. Files whose text is still being read are found once it is.'}
      </EmptyState>}>
      {(d) => (
        <div className={styles.stack}>
          <p className={styles.muted} role="status">
            {plural(d.results.length, 'file')} holding every word{d.rehashing > 0 ? `; ${plural(d.rehashing, 'file')} being indexed again after a key change, found once they are` : ''}
          </p>
          <ul className={styles.hits}>
            {d.results.map((hit) => (
              <li key={`${hit.fileId}:${hit.mediaItemId ?? ''}`} className={styles.hit}>
                <span className={styles.row}>
                  <Link href={whereOf(hit)} className={styles.hitName}>{hit.name}</Link>
                  <Badge>{FORMATS[hit.format] ?? hit.format}</Badge>
                  {hit.method !== 'native' ? <Badge tone="warn">Read by OCR</Badge> : null}
                  {hit.mediaSetId !== null ? <span className={styles.muted}>In a media set</span> : null}
                  {hit.markings.map((m) => <Marking key={m.id}>{m.name}</Marking>)}
                </span>
                {hit.passages.map((p, i) => (
                  <p key={i} className={styles.passage}>
                    <span className={styles.passageWhere}>{p.label}</span> <Marked text={p.text} marks={p.marks} />
                  </p>
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}
    </QueryView>
  );
}

type Source = { fileId: string } | { mediaSetId: string; itemId: string };

/** A file's text, page by page from the first, more read as asked for. */
export function FileTextDialog({ source, name, onClose }: { source: Source; name: string; onClose: () => void }) {
  const { api } = useData();
  const ofFile = useQuery('getFileText', 'fileId' in source ? { params: { fileId: source.fileId }, query: { from: 1, count: 50 } } : null);
  const ofItem = useQuery('getMediaItemText', 'fileId' in source ? null : { params: { mediaSetId: source.mediaSetId, itemId: source.itemId }, query: { from: 1, count: 50 } });
  const first = 'fileId' in source ? ofFile : ofItem;
  const [more, setMore] = useState<{ pages: Text['pages']; next: number | null; pending: boolean; error: unknown }>({ pages: [], next: null, pending: false, error: undefined });
  const readMore = async (from: number) => {
    setMore((m) => ({ ...m, pending: true, error: undefined }));
    try {
      const got = 'fileId' in source
        ? await api.call('getFileText', { params: { fileId: source.fileId }, query: { from, count: 50 } })
        : await api.call('getMediaItemText', { params: { mediaSetId: source.mediaSetId, itemId: source.itemId }, query: { from, count: 50 } });
      setMore((m) => ({ pages: [...m.pages, ...got.pages], next: got.next, pending: false, error: undefined }));
    } catch (error) {
      setMore((m) => ({ ...m, pending: false, error }));
    }
  };
  return (
    <Dialog open onClose={onClose} title={`Text of ${name}`} size="lg">
      <QueryView query={first} what="Its text">
        {(t) => {
          if (t.status === 'none') return <p className={styles.muted}>Silo does not read text from this kind of file.</p>;
          if (t.status === 'pending') return <p className={styles.muted} role="status">Its text is being read. Scans and images take longer: they are read by OCR.</p>;
          if (t.status === 'failed') return <p className={styles.muted}>Its text could not be read: {FAILURES[t.failure ?? ''] ?? 'the reason was not given'}.</p>;
          const pages = [...t.pages, ...more.pages];
          const next = more.pages.length > 0 ? more.next : t.next;
          return (
            <div className={styles.stack}>
              <p className={styles.muted}>
                {FORMATS[t.format ?? ''] ?? 'A document'}, {plural(t.pageCount, t.format === 'pptx' ? 'slide' : t.format === 'xlsx' ? 'sheet' : 'page')}
                {t.method !== 'native' ? `; ${t.method === 'ocr' ? 'all' : 'some'} read by OCR${t.ocrConfidence !== null ? ` (${t.ocrConfidence}% sure)` : ''}, so a word may be misread` : ''}
                {t.truncated ? '; cut at 2,000,000 characters' : ''}
              </p>
              {pages.map((p) => (
                <section key={p.n} className={styles.textPage} aria-label={p.label}>
                  <h3 className={styles.textPageLabel}>{p.label}{p.ocr ? <Badge tone="warn">OCR</Badge> : null}</h3>
                  <pre className={styles.textBody}>{p.text === '' ? '(no text)' : p.text}</pre>
                </section>
              ))}
              {more.error !== undefined ? <ErrorMessage error={more.error} /> : null}
              {next !== null ? <Button pending={more.pending} onClick={() => void readMore(next)}>Read on from {pages.at(-1)?.label === undefined ? 'here' : `after ${pages.at(-1)!.label}`}</Button> : null}
            </div>
          );
        }}
      </QueryView>
    </Dialog>
  );
}
