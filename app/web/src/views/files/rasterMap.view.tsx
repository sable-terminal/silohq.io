'use client';

// A raster on the map (D316): imagery or elevation drawn over the base map from its own tiles, read
// through the gateway as the base map's are (so the viewer's access applies to every tile). For
// elevation, a click reads the height there, and clicks lay a line whose profile is read along it:
// its length on the ground, lowest and highest points, climb and descent, drawn as a chart.

import { useEffect, useRef, useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { api } from '../../api/client.api.ts';
import { Button } from '../../components/button.component.tsx';
import { Properties } from '../../components/page.component.tsx';
import { ErrorMessage, Loading } from '../../components/states.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { baseMapAvailability, loadMapLibre } from '../../canvas/baseMapView.canvas.ts';
import { baseMapStyle } from '../../canvas/baseMap.canvas.ts';
import { formatNumber, plural } from '../../utils/format.util.ts';
import styles from './files.view.module.css';

type Profile = NonNullable<Output<'readMediaItemElevation'>['profile']>;
type LonLat = { lon: number; lat: number };

/** A fully transparent 1 x 1 PNG: where a raster has no tile, nothing is drawn. */
const EMPTY = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0)).buffer;
let rasterProtocol = false;

function rgb(token: string): [number, number, number] {
  const probe = document.createElement('span');
  probe.style.color = `var(${token})`;
  document.body.appendChild(probe);
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle(probe).color);
  probe.remove();
  return m === null ? [128, 128, 128] : [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** A profile as a line chart: distance along, height up. */
function ProfileChart({ profile }: { profile: Profile }) {
  const valid = profile.points.filter((p) => p.elevation !== null);
  if (valid.length < 2 || profile.lowest === null || profile.highest === null) return <p className={styles.muted}>The line crosses no elevation.</p>;
  const w = 600;
  const h = 160;
  const span = profile.highest - profile.lowest || 1;
  const x = (d: number) => (d / (profile.length || 1)) * w;
  const y = (e: number) => h - 8 - ((e - profile.lowest!) / span) * (h - 16);
  const path = profile.points.reduce((acc, p, i) => {
    if (p.elevation === null) return acc;
    const prev = profile.points[i - 1];
    return `${acc}${prev === undefined || prev.elevation === null ? 'M' : 'L'}${x(p.distance).toFixed(1)},${y(p.elevation).toFixed(1)} `;
  }, '');
  return (
    <figure className={styles.profile}>
      <svg viewBox={`0 0 ${w} ${h}`} className={styles.profileChart} role="img" aria-label={`Elevation along the line, from ${formatNumber(profile.lowest, 1)} to ${formatNumber(profile.highest, 1)}`}>
        <path d={path} className={styles.profileLine} />
      </svg>
      <figcaption className={styles.muted}>{formatNumber(profile.length, 0)} m on the ground; height {formatNumber(profile.lowest, 1)} to {formatNumber(profile.highest, 1)}.</figcaption>
    </figure>
  );
}

export function RasterMap({ mediaSetId, itemId, name }: { mediaSetId: string; itemId: string; name: string }) {
  const info = useQuery('getMediaItemRaster', { params: { mediaSetId, itemId } }, { refreshMs: 5_000 });
  const elevation = useMutation('readMediaItemElevation', { refresh: false });
  const host = useRef<HTMLDivElement>(null);
  const [line, setLine] = useState<LonLat[]>([]);
  const [spot, setSpot] = useState<{ at: LonLat; elevation: number | null } | undefined>();
  const [problem, setProblem] = useState<unknown>();
  const mapRef = useRef<{ setLine: (l: LonLat[]) => void } | undefined>(undefined);
  const r = info.data;
  const ready = r?.status === 'done' && r.bounds !== null;
  useEffect(() => {
    if (!ready || host.current === null) return undefined;
    let disposed = false;
    let remove: (() => void) | undefined;
    void (async () => {
      try {
        const maplibre = await loadMapLibre();
        if (!rasterProtocol) {
          maplibre.addProtocol('siloraster', async (params, abort) => {
            const [, set, item, z, x, y] = /^siloraster:\/\/([^/]+)\/([^/]+)\/(\d+)\/(\d+)\/(\d+)/.exec(params.url) ?? [];
            const tile = await api.call('readMediaItemTile', { params: { mediaSetId: set!, itemId: item!, z: Number(z), x: Number(x), y: Number(y) } }, { signal: abort.signal });
            return { data: tile.content === null ? EMPTY : Uint8Array.from(atob(tile.content), (c) => c.charCodeAt(0)).buffer };
          });
          rasterProtocol = true;
        }
        const base = await baseMapAvailability();
        if (disposed || host.current === null) return;
        const colours = { surface: rgb('--surface'), sunken: rgb('--surface-sunken'), border: rgb('--border'), strong: rgb('--border-strong'), text: rgb('--text'), info: rgb('--info'), ok: rgb('--ok') };
        const style = 'source' in base ? baseMapStyle(base.source, colours) as { sources: Record<string, unknown>; layers: unknown[] } : { version: 8, sources: {}, layers: [] };
        const [w, s, e, n] = r!.bounds!;
        const map = new maplibre.Map({
          container: host.current, style: style as never, attributionControl: false, renderWorldCopies: false, maxZoom: Math.min(24, (r!.maxZoom ?? 18) + 3),
          bounds: [[w, s], [e, n]], fitBoundsOptions: { padding: 24 },
        });
        map.on('load', () => {
          map.addSource('raster', { type: 'raster', tiles: [`siloraster://${mediaSetId}/${itemId}/{z}/{x}/{y}`], tileSize: 256, minzoom: r!.minZoom ?? 0, maxzoom: r!.maxZoom ?? 18, bounds: [w, s, e, n] });
          map.addLayer({ id: 'raster', type: 'raster', source: 'raster', paint: { 'raster-resampling': 'nearest' } });
          map.addSource('line', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
          map.addLayer({ id: 'line', type: 'line', source: 'line', paint: { 'line-color': `rgb(${colours.info.join(',')})`, 'line-width': 2 } });
          map.addLayer({ id: 'vertices', type: 'circle', source: 'line', paint: { 'circle-radius': 4, 'circle-color': `rgb(${colours.info.join(',')})` } });
        });
        mapRef.current = {
          setLine: (l) => {
            const source = map.getSource('line') as { setData?: (d: unknown) => void } | undefined;
            source?.setData?.({
              type: 'FeatureCollection',
              features: [
                ...(l.length >= 2 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: l.map((p) => [p.lon, p.lat]) } }] : []),
                ...l.map((p) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } })),
              ],
            });
          },
        };
        if (r!.elevation === true) {
          map.on('click', (ev) => {
            const at = { lon: ev.lngLat.lng, lat: ev.lngLat.lat };
            setLine((l) => (l.length >= 100 ? l : [...l, at]));
            void api.call('readMediaItemElevation', { params: { mediaSetId, itemId }, body: { points: [at] } }).then((out) => setSpot({ at, elevation: out.points[0]!.elevation }), setProblem);
          });
        }
        remove = () => map.remove();
      } catch (error) {
        if (!disposed) setProblem(error);
      }
    })();
    return () => { disposed = true; mapRef.current = undefined; remove?.(); };
  }, [ready, mediaSetId, itemId, r]);
  useEffect(() => { mapRef.current?.setLine(line); }, [line]);
  if (info.status === 'error') return <ErrorMessage error={info.error} />;
  if (r === undefined) return <Loading label="Reading the raster" block={false} />;
  if (r.status === 'pending') return <p className={styles.muted} role="status">It is being drawn into map tiles.</p>;
  if (r.status === 'failed') return <p className={styles.muted}>It could not be drawn on the map: {r.failure === 'georeference' ? 'it says nowhere where it lies' : (r.failure ?? 'the reason was not given').replaceAll('_', ' ')}.</p>;
  if (r.status === 'none') return <p className={styles.muted}>Silo does not draw this kind of file on the map.</p>;
  return (
    <div className={styles.stack} data-grow-host="">
      <div ref={host} className={styles.rasterMap} role="region" aria-label={`${name} on the map`} />
      {problem !== undefined ? <ErrorMessage error={problem} /> : null}
      <Properties columns={1} items={[
        // Its frame in pixels is with the item's other facts.
        ['Bands', `${formatNumber(r.bands ?? 0)}${r.bands === 1 ? ' (elevation or a single channel)' : r.bands === 3 ? ' (colour)' : ''}`],
        ['Reference', r.epsg === null ? 'Corner coordinates' : `EPSG:${r.epsg}`],
        ['Zooms', `${r.minZoom} to ${r.maxZoom}`],
      ]} />
      {r.elevation === true ? (
        <div className={styles.stack} data-grow-host="">
          <p className={styles.muted}>Click the map for the height there; each click adds a point to a line for its profile.</p>
          {spot !== undefined ? <p role="status">{spot.elevation === null ? 'No height there.' : `Height ${formatNumber(spot.elevation, 2)} at ${spot.at.lat.toFixed(5)}, ${spot.at.lon.toFixed(5)}`}</p> : null}
          <span className={styles.row}>
            <Button size="sm" disabled={line.length < 2} pending={elevation.pending}
              onClick={() => void elevation.run({ params: { mediaSetId, itemId }, body: { line, samples: 200 } })}>Profile along the line ({plural(line.length, 'point')})</Button>
            <Button size="sm" variant="ghost" disabled={line.length === 0} onClick={() => { setLine([]); setSpot(undefined); }}>Clear the line</Button>
          </span>
          {elevation.error !== undefined ? <ErrorMessage error={elevation.error} /> : null}
          {elevation.data?.profile ? (
            <>
              <ProfileChart profile={elevation.data.profile} />
              <Properties columns={2} items={[
                ['Length', `${formatNumber(elevation.data.profile.length, 0)} m`],
                ['Climb', `${formatNumber(elevation.data.profile.climb, 1)}`],
                ['Descent', `${formatNumber(elevation.data.profile.descent, 1)}`],
                ['Lowest to highest', elevation.data.profile.lowest === null ? '—' : `${formatNumber(elevation.data.profile.lowest, 1)} to ${formatNumber(elevation.data.profile.highest ?? 0, 1)}`],
              ]} />
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
