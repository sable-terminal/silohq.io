'use client';

// A scan coloured by its deviation from nominal (D315): each point of an aligned scan drawn in 3D,
// blue where it lies under its feature's nominal surface, red where it stands proud, neutral on it,
// to the plan's largest tolerance at either end; points no feature took are drawn faint. Drag to
// turn, scroll to zoom. three.js, loaded when the view opens.

import { useEffect, useRef, useState } from 'react';
import { ErrorMessage, Loading } from '../../components/states.component.tsx';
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
  const host = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState<unknown>();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | undefined;
    void (async () => {
      try {
        const [T, { OrbitControls }] = await Promise.all([import('three'), import('three/addons/controls/OrbitControls.js')]);
        if (disposed || host.current === null) return;
        const el = host.current;
        const renderer = new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
        renderer.setPixelRatio(window.devicePixelRatio);
        el.appendChild(renderer.domElement);
        const scene = new T.Scene();
        const n = data.deviations.length;
        const colours = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) colours.set(deviationColour(data.deviations[i]!, data.scale), i * 3);
        const geometry = new T.BufferGeometry();
        geometry.setAttribute('position', new T.BufferAttribute(data.positions, 3));
        geometry.setAttribute('color', new T.BufferAttribute(colours, 3));
        geometry.computeBoundingSphere();
        const sphere = geometry.boundingSphere!;
        const material = new T.PointsMaterial({ size: Math.max(sphere.radius / 400, 0.05), vertexColors: true, sizeAttenuation: true });
        scene.add(new T.Points(geometry, material));
        const camera = new T.PerspectiveCamera(40, 1, sphere.radius / 100, sphere.radius * 20);
        camera.position.set(sphere.center.x + sphere.radius * 1.2, sphere.center.y - sphere.radius * 1.6, sphere.center.z + sphere.radius * 1.4);
        camera.up.set(0, 0, 1);
        const controls = new OrbitControls(camera, renderer.domElement);
        controls.target.copy(sphere.center);
        controls.update();
        const draw = () => renderer.render(scene, camera);
        controls.addEventListener('change', draw);
        const resize = () => {
          const w = el.clientWidth || 600;
          const h = el.clientHeight || 420;
          renderer.setSize(w, h, false);
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          draw();
        };
        const observer = new ResizeObserver(resize);
        observer.observe(el);
        resize();
        setReady(true);
        cleanup = () => {
          observer.disconnect();
          controls.dispose();
          geometry.dispose();
          material.dispose();
          renderer.dispose();
          renderer.domElement.remove();
        };
      } catch (error) {
        if (!disposed) setProblem(error);
      }
    })();
    return () => { disposed = true; cleanup?.(); };
  }, [data]);
  return (
    <div className={styles.stack}>
      {problem !== undefined ? <ErrorMessage error={problem} /> : null}
      {!ready && problem === undefined ? <Loading label="Drawing the scan" block={false} /> : null}
      <div ref={host} className={styles.deviationCanvas} role="img" aria-label={label} />
      <div className={styles.deviationLegend} aria-hidden="true">
        <span>-{formatNumber(data.scale, 3)}</span><span className={styles.deviationScale} /><span>+{formatNumber(data.scale, 3)}</span>
      </div>
      <p className={styles.muted}>Blue lies under its nominal surface, red stands proud, grey is on it; the ends are the plan&apos;s largest tolerance. Faint points belong to no feature.</p>
    </div>
  );
}
