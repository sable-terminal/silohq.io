'use client';

// Points drawn in 3D (D315): a scan, or a scan coloured by its deviation. three.js, loaded when it
// is first drawn; drag to turn, scroll to zoom, right-drag to move. Z is up, as surveys have it.

import { useEffect, useRef, useState } from 'react';
import { ErrorMessage, Loading } from './states.component.tsx';
import styles from './points.component.module.css';

export interface PointsData {
  /** x, y, z of each point, near the origin. */
  positions: Float32Array;
  /** r, g, b of each point, 0 to 1. */
  colours: Float32Array;
}

export function PointsCanvas({ data, label }: { data: PointsData; label: string }) {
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
        const geometry = new T.BufferGeometry();
        geometry.setAttribute('position', new T.BufferAttribute(data.positions, 3));
        geometry.setAttribute('color', new T.BufferAttribute(data.colours, 3));
        geometry.computeBoundingSphere();
        const sphere = geometry.boundingSphere!;
        const material = new T.PointsMaterial({ size: Math.max(sphere.radius / 400, 0.0005), vertexColors: true, sizeAttenuation: true });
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
    <>
      {problem !== undefined ? <ErrorMessage error={problem} /> : null}
      {!ready && problem === undefined ? <Loading label="Drawing the points" block={false} /> : null}
      <div ref={host} className={styles.canvas} role="img" aria-label={label} />
    </>
  );
}
