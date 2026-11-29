'use client';

// A point cloud in a media set, drawn in 3D beside its facts (D315): up to a quarter of a million of
// its points, in the file's own colours, else its intensity in greys, else greys by height. Opening
// it is opening the file (recorded as file_opened); the whole scan is downloaded for anything more.

import { useMemo } from 'react';
import { PointsCanvas, type PointsData } from '../../components/points.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { useQuery } from '../../data/query.data.ts';
import { formatNumber } from '../../utils/format.util.ts';
import styles from './files.view.module.css';

const bytesOf = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** Points as the canvas draws them: colour from the file where it has some, else greys. */
export function pointsOf(reply: { positions: string; colours: string | null; intensity: string | null }): PointsData {
  const raw = bytesOf(reply.positions);
  const positions = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  const n = positions.length / 3;
  const colours = new Float32Array(n * 3);
  if (reply.colours !== null) {
    const rgb = bytesOf(reply.colours);
    for (let i = 0; i < n * 3; i++) colours[i] = rgb[i]! / 255;
  } else if (reply.intensity !== null) {
    const v = bytesOf(reply.intensity);
    for (let i = 0; i < n; i++) colours.fill(0.2 + (v[i]! / 255) * 0.65, i * 3, i * 3 + 3);
  } else {
    let low = Infinity;
    let high = -Infinity;
    for (let i = 0; i < n; i++) { low = Math.min(low, positions[i * 3 + 2]!); high = Math.max(high, positions[i * 3 + 2]!); }
    const span = high - low || 1;
    for (let i = 0; i < n; i++) colours.fill(0.68 - ((positions[i * 3 + 2]! - low) / span) * 0.45, i * 3, i * 3 + 3);
  }
  return { positions, colours };
}

export function PointCloudPreview({ mediaSetId, itemId, name }: { mediaSetId: string; itemId: string; name: string }) {
  const read = useQuery('getMediaItemPoints', { params: { mediaSetId, itemId } });
  const points = useMemo(() => (read.data === undefined ? undefined : pointsOf(read.data)), [read.data]);
  return (
    <QueryView query={read} what="The scan">
      {(d) => (
        <div className={styles.stackTight}>
          {points !== undefined ? <PointsCanvas data={points} label={`${name}, ${formatNumber(d.shown)} points drawn`} /> : null}
          <p className={styles.muted}>
            {d.shown === d.total ? `All ${formatNumber(d.total)} points` : `${formatNumber(d.shown)} of its ${formatNumber(d.total)} points (every ${formatNumber(d.thinnedBy)})`}
            {d.colours !== null ? ', in its own colours' : d.intensity !== null ? ', shaded by intensity' : ', shaded by height'}. Drag to turn, scroll to zoom.
          </p>
        </div>
      )}
    </QueryView>
  );
}
