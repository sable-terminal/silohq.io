'use client';

// A time-series property on the object view (D311): its series read where its points live, over a
// range the reader chooses, drawn as a line the chart's width. Where the points are few every one
// is drawn; where they fit a read, each pixel column's first, last, lowest and highest (so no spike
// is lost); beyond that, each column's window from the source, drawn as a band from lowest to
// highest with the average through it. The caption says which, and who reduced the points.
// In SVG with sizes as attributes, marks neutral, nothing animated.

import { useMemo, useState } from 'react';
import type { Input, Output } from '../../api/client.api.ts';
import { Segmented } from '../../components/field.component.tsx';
import { RefusalNotice } from '../../components/refusal.component.tsx';
import { EmptyNote, ErrorMessage, Loading } from '../../components/states.component.tsx';
import { useQuery } from '../../data/query.data.ts';
import { formatNumber, plural } from '../../utils/format.util.ts';
import styles from './object.view.module.css';

type View = Extract<Output<'readObjectView'>, { outcome: 'object' }>['view'];
type Series = Extract<Output<'readSeries'>, { outcome: 'series' }>['series'];

const RANGES = { hour: ['Last hour', 3_600_000], day: ['24 hours', 86_400_000], week: ['7 days', 7 * 86_400_000], month: ['30 days', 30 * 86_400_000] } as const;
type Range = keyof typeof RANGES;

const W = 640;
const H = 200;
const PAD = { l: 56, r: 16, t: 12, b: 28 };
const when = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Each time-series property the reader sees plainly, with a name to read. */
export const seriesProperties = (view: View) =>
  view.properties.filter((p) => p.dataType === 'timeseries' && p.effect === 'allow' && (typeof p.value === 'string' || typeof p.value === 'number'));

function Chart({ series, label }: { series: Series; label: string }) {
  const drawn = useMemo(() => {
    const envelope = series.chart?.envelope ?? null;
    const points = series.points ?? [];
    const values = envelope !== null ? envelope.flatMap((c) => [c.min, c.max]) : points.map((p) => p.v);
    const lo = values.length === 0 ? 0 : Math.min(...values);
    const hi = values.length === 0 ? 1 : Math.max(...values);
    const span = hi - lo === 0 ? 1 : hi - lo;
    const x = (t: number) => PAD.l + ((W - PAD.l - PAD.r) * (t - series.from)) / Math.max(1, series.to - series.from);
    const y = (v: number) => H - PAD.b - ((H - PAD.t - PAD.b) * (v - lo)) / span;
    return {
      lo, hi, empty: values.length === 0,
      line: (envelope !== null ? envelope.map((c) => `${x(c.t)},${y(c.avg)}`) : points.map((p) => `${x(p.t)},${y(p.v)}`)).join(' '),
      band: envelope === null ? null : [...envelope.map((c) => `${x(c.t)},${y(c.max)}`), ...[...envelope].reverse().map((c) => `${x(c.t)},${y(c.min)}`)].join(' '),
    };
  }, [series]);
  const unit = series.unit === null ? '' : ` ${series.unit}`;
  const method = series.chart?.method;
  const how = method === 'envelope' ? 'each column\'s lowest, highest and average, computed by the source'
    : method === 'm4' ? 'each column\'s first, last, lowest and highest point, so no spike is lost'
      : `every point (${plural(series.points?.length ?? 0, 'point')})`;
  return (
    <figure className={styles.seriesFigure}>
      {drawn.empty ? <EmptyNote>No points in this range.</EmptyNote> : (
        <svg viewBox={`0 0 ${W} ${H}`} className={styles.seriesSvg} role="img" aria-label={`${label}${unit}, ${how}`}>
          <line x1={PAD.l} y1={H - PAD.b} x2={W - PAD.r} y2={H - PAD.b} className={styles.seriesAxis} />
          <line x1={PAD.l} y1={PAD.t} x2={PAD.l} y2={H - PAD.b} className={styles.seriesAxis} />
          <text x={PAD.l - 6} y={PAD.t + 10} textAnchor="end" className={styles.seriesLabel}>{formatNumber(drawn.hi, 2)}{unit}</text>
          <text x={PAD.l - 6} y={H - PAD.b} textAnchor="end" className={styles.seriesLabel}>{formatNumber(drawn.lo, 2)}{unit}</text>
          <text x={PAD.l} y={H - 8} className={styles.seriesLabel}>{when.format(series.from)}</text>
          <text x={W - PAD.r} y={H - 8} textAnchor="end" className={styles.seriesLabel}>{when.format(series.to)}</text>
          {drawn.band !== null ? <polygon points={drawn.band} className={styles.seriesBand} /> : null}
          <polyline points={drawn.line} className={styles.seriesLine} />
        </svg>
      )}
      <figcaption className={styles.muted}>{series.name}: {how}. Read from its system just now.</figcaption>
    </figure>
  );
}

function SeriesChart({ view, property }: { view: View; property: View['properties'][number] }) {
  const [range, setRange] = useState<Range>('day');
  // The range's end, fixed when it is chosen (to the minute), so the read is one question until the reader asks again.
  const [to, setTo] = useState(() => Math.floor(Date.now() / 60_000) * 60_000);
  const input: Input<'readSeries'> = {
    body: {
      objectTypeId: view.objectTypeId, object: { objectId: view.id }, propertyId: property.identityId,
      from: new Date(to - RANGES[range][1]).toISOString(), to: new Date(to).toISOString(), read: { kind: 'chart', width: W - PAD.l - PAD.r },
    },
  };
  const read = useQuery('readSeries', input, { keepPrevious: true });
  const choose = (next: Range) => {
    setRange(next);
    setTo(Math.floor(Date.now() / 60_000) * 60_000);
  };
  return (
    <div className={styles.seriesItem}>
      <div className={styles.seriesHead}>
        <h3 className={styles.seriesTitle}>{property.displayName}</h3>
        <Segmented label="Range" name={`range-${property.identityId}`} value={range} onChange={choose}
          options={(Object.keys(RANGES) as Range[]).map((k) => ({ value: k, label: RANGES[k][0] }))} />
      </div>
      {read.status === 'error' ? <ErrorMessage error={read.error} onRetry={read.refetch} />
        : read.data === undefined ? <Loading label="Reading the series" block={false} />
          : read.data.outcome === 'refusal' ? <RefusalNotice refusal={read.data.refusal} />
            : read.data.outcome === 'not_found' ? <p className={styles.muted}>This series is not visible to you.</p>
              : <Chart series={read.data.series} label={property.displayName} />}
    </div>
  );
}

/** The object's series, one chart each. */
export function SeriesSection({ view }: { view: View }) {
  const properties = seriesProperties(view);
  if (properties.length === 0) return null;
  return (
    <section id="series" className={styles.block} aria-labelledby="series-title">
      <h2 id="series-title" className={styles.blockTitle}>Series</h2>
      {properties.map((p) => <SeriesChart key={p.identityId} view={view} property={p} />)}
    </section>
  );
}
