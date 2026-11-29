'use client';

// A scan coloured by its deviation from nominal (D315): each point of an aligned scan drawn in 3D,
// blue where it lies under its feature's nominal surface, red where it stands proud, neutral on it,
// to the plan's largest tolerance at either end; points no feature took are drawn faint. Drawn by
// components/points.component.tsx.

import { useMemo } from 'react';
import { PointsCanvas, type PointsData } from '../../components/points.component.tsx';
import { formatNumber } from '../../utils/format.util.ts';
import styles from './studio.view.module.css';

export interface DeviationData {
  /** Positions relative to the scan's origin, x y z per point. */
  positions: Float32Array;
  /** Signed deviation per point; NaN where no feature took it. */
  deviations: Float32Array;
  /** The colour scale's end: the plan's largest tolerance. */
  scale: number;
}

/** Blue (under) through a neutral grey to red (proud), by deviation over scale. */
export function deviationColour(d: number, scale: number): [number, number, number] {
  if (Number.isNaN(d)) return [0.78, 0.78, 0.8];
  const t = Math.max(-1, Math.min(1, d / (scale || 1)));
  const grey: [number, number, number] = [0.62, 0.64, 0.68];
  const end: [number, number, number] = t < 0 ? [0.12, 0.38, 0.86] : [0.86, 0.2, 0.16];
  const a = Math.abs(t);
  return [grey[0] + (end[0] - grey[0]) * a, grey[1] + (end[1] - grey[1]) * a, grey[2] + (end[2] - grey[2]) * a];
}

export function DeviationView({ data, label }: { data: DeviationData; label: string }) {
  const points = useMemo<PointsData>(() => {
    const n = data.deviations.length;
    const colours = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) colours.set(deviationColour(data.deviations[i]!, data.scale), i * 3);
    return { positions: data.positions, colours };
  }, [data]);
  return (
    <div className={styles.stack} data-grow-host="">
      <PointsCanvas data={points} label={label} />
      <div className={styles.deviationLegend} aria-hidden="true">
        <span>-{formatNumber(data.scale, 3)}</span><span className={styles.deviationScale} /><span>+{formatNumber(data.scale, 3)}</span>
      </div>
      <p className={styles.muted}>Blue lies under its nominal surface, red stands proud, grey is on it; the ends are the plan&apos;s largest tolerance. Faint points belong to no feature.</p>
    </div>
  );
}
