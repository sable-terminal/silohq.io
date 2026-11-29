'use client';

// Series Siloes (D311): copies of series kept by Silo, a time and a value for each point, filed
// by series and day with hourly and daily summaries, so a long range reads quickly. The page says
// what one holds (counts, never a name), where a time-series property reads it from, and takes
// points pasted as lines of a time and a value, for a series named once. Systems send theirs to
// the same endpoint, by API.

import { useState } from 'react';
import { Badge } from '../../components/badge.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { FormActions, TextArea, TextField } from '../../components/field.component.tsx';
import { Page, Panel, Properties, Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyState, ErrorMessage } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { formatNumber, plural } from '../../utils/format.util.ts';
import { useSiloChoice } from './overview.view.tsx';
import type { Silo } from './words.view.ts';
import styles from './siloes.view.module.css';
import { Tutorial } from '../tutorial.view.tsx';

/** Lines of a time and a value, comma or tab between; a line that does not read is counted, never guessed. */
export function pointsFrom(text: string): { points: { t: string; v: number }[]; unreadable: number } {
  const points: { t: string; v: number }[] = [];
  let unreadable = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const [t, v] = line.split(/[,\t]/).map((x) => x.trim());
    const value = Number(v);
    if (t === undefined || t === '' || Number.isNaN(Date.parse(t)) || v === undefined || v === '' || !Number.isFinite(value)) { unreadable += 1; continue; }
    points.push({ t, v: value });
  }
  return { points, unreadable };
}

function Holds({ silo }: { silo: Silo }) {
  const say = useToast();
  const totals = useQuery('readSeriesSiloTotals', { params: { siloId: silo.id } });
  const append = useMutation('appendSeriesPoints', { invalidates: ['readSeriesSiloTotals', 'getSilo'] });
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const read = pointsFrom(text);
  return (
    <div className={styles.stack} data-grow-host="">
      <QueryView query={totals} what="What it holds">
        {(t) => (
          <Panel>
            <Properties items={[
              ['Series', formatNumber(t.series)],
              ['Points', formatNumber(t.points)],
              ['Kept for', plural(silo.retentionDays, 'day')],
              ['Read from', t.connectionId === null ? 'Being set up' : <span key="c">its connection, object <code>points</code>: series, at, value</span>],
            ]} />
          </Panel>
        )}
      </QueryView>
      <p className={styles.muted}>
        To chart a series on an object, give its type a time-series property whose points are this Silo&apos;s connection, object points (series field series,
        time field at, value field value), and map the property to the field naming each object&apos;s series.
      </p>
      <Section title="Send points" description="Each line a time (ISO 8601; without an offset, UTC) and a value. A time already held is replaced.">
        <form className={styles.form} onSubmit={async (e) => {
          e.preventDefault();
          const r = await append.run({ params: { siloId: silo.id }, body: { series: [{ name: name.trim(), points: read.points }] } });
          if (r.ok) {
            say(`${plural(r.data.points, 'point')} kept, over ${plural(r.data.days, 'day')}`);
            setText('');
          }
        }}>
          <TextField label="Series" required maxLength={4096} value={name} onChange={(e) => setName(e.target.value)} hint="Its name, as the objects name it: a tag, a meter, a stream." />
          <TextArea label="Points" required rows={8} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false}
            hint={text.trim() === '' ? '2026-11-26T09:00:00Z, 51.2' : `${plural(read.points.length, 'point')} read${read.unreadable > 0 ? `; ${plural(read.unreadable, 'line')} not read` : ''}`} />
          {append.error !== undefined ? <ErrorMessage error={append.error} /> : null}
          <FormActions>
            <Button type="submit" variant="primary" pending={append.pending} blocked={append.blocked}
              disabled={name.trim() === '' || read.points.length === 0 || read.unreadable > 0}>Send {plural(read.points.length, 'point')}</Button>
          </FormActions>
        </form>
      </Section>
    </div>
  );
}

export function SeriesSiloes() {
  const { silo, picker, none } = useSiloChoice('series');
  usePageContext({ scope: { kind: 'page', page: 'siloes' }, scopeLabel: 'Series' });
  return (
    <Page title="Series" description="Copies of series, a time and a value for each point, kept with hourly and daily summaries so long ranges read quickly."
      crumbs={[{ label: 'Siloes', href: '/siloes/overview/' }]} meta={silo !== undefined ? <Badge>{silo.name}</Badge> : undefined}>
      <div className={styles.stack} data-grow-host="">
        {picker}
        {none ? <Tutorial of="siloes.series" title="No series Silo yet">Make one from the Siloes page: choose Series as its kind.</Tutorial> : silo !== undefined ? <Holds silo={silo} /> : null}
      </div>
    </Page>
  );
}
