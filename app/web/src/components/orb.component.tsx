'use client';

// The orb behind the pages before sign-in (ENG-851): the website's sphere of glowing wire (website/client's
// orb.component.tsx, ENG-704), so Silo's first page reads as silohq.io's does. Only its still states are drawn here,
// from the same seeded wires, so it is the same sphere: neat (its wires wound evenly round it, as at the top of the home
// page) or tidy (rings of latitude and meridians). It turns slowly and breathes.
//
// three.js is loaded after the page, so the card never waits on it; the drawing fades in once it is ready. It rests
// while its tab is hidden, holds still for people who ask for less motion, and draws nothing where the browser has no
// WebGL: the ground's own glow stays, and the page reads the same.

import { useEffect, useRef } from 'react';
import styles from './orb.component.module.css';

type Three = typeof import('three');

const RADIUS = 1.25;
const POINTS = 220;

const VERTEX = /* glsl */ `
uniform float uTime;
uniform float uRadius;
attribute vec3 aSeed;
varying float vAlpha;
varying float vHue;
void main() {
  vec3 out_ = normalize(position + 1e-5);
  // At rest it breathes.
  vec3 pos = position + out_ * uRadius * 0.012 * sin(uTime * 0.9 + aSeed.y * 6.28318530718);
  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * mv;
  // Nearer wires brighter: the sphere reads as round.
  float near = smoothstep(-7.6, -4.4, mv.z);
  vAlpha = mix(0.10, 0.9, near);
  vHue = aSeed.z;
}
`;

const FRAGMENT = /* glsl */ `
uniform vec3 uCalm;
uniform vec3 uCalm2;
uniform float uOpacity;
varying float vAlpha;
varying float vHue;
void main() {
  gl_FragColor = vec4(mix(uCalm, uCalm2, vHue), vAlpha * uOpacity);
}
`;

/** A seeded random, so the orb is the same on every visit (and the website's, drawn from the same seed). */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The wires, each a closed loop: a circle wound round the sphere when neat, a ring or meridian when tidy. */
function wires(T: Three, count: number, tidy: boolean): import('three').BufferGeometry {
  const random = seeded(20261222);
  const vertices = count * POINTS;
  const position = new Float32Array(vertices * 3);
  const seed = new Float32Array(vertices * 3);
  const index = new Uint32Array(vertices * 2);
  const rings = Math.round(count * 0.55);
  const meridians = count - rings;
  for (let w = 0; w < count; w += 1) {
    // Neat: the circle's axis spread evenly over the sphere (a Fibonacci spiral), its start turned at random.
    const k = (w + 0.5) / count;
    const polar = Math.acos(1 - 2 * k);
    const around = Math.PI * (1 + Math.sqrt(5)) * w;
    const n = [Math.sin(polar) * Math.cos(around), Math.cos(polar), Math.sin(polar) * Math.sin(around)];
    const helper = Math.abs(n[1]!) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let u = [n[1]! * helper[2]! - n[2]! * helper[1]!, n[2]! * helper[0]! - n[0]! * helper[2]!, n[0]! * helper[1]! - n[1]! * helper[0]!];
    const ul = Math.hypot(u[0]!, u[1]!, u[2]!);
    u = u.map((x) => x / ul);
    let v = [n[1]! * u[2]! - n[2]! * u[1]!, n[2]! * u[0]! - n[0]! * u[2]!, n[0]! * u[1]! - n[1]! * u[0]!];
    const turn = random() * Math.PI * 2;
    const [cu, su] = [Math.cos(turn), Math.sin(turn)];
    [u, v] = [u.map((x, i) => x * cu + v[i]! * su), v.map((x, i) => x * cu - u[i]! * su)];
    let c = [0, 0, 0];
    if (tidy) {
      // Tidy: rings of latitude, evenly spaced, then meridians, evenly turned.
      if (w < rings) {
        const y = RADIUS * 0.96 * (-1 + (2 * (w + 0.5)) / rings);
        const r = Math.sqrt(Math.max(0, RADIUS * RADIUS - y * y));
        c = [0, y, 0];
        u = [r, 0, 0];
        v = [0, 0, r];
      } else {
        const phi = (Math.PI * (w - rings)) / meridians;
        u = [RADIUS * Math.cos(phi), 0, RADIUS * Math.sin(phi)];
        v = [0, RADIUS, 0];
      }
    } else {
      u = u.map((x) => x * RADIUS);
      v = v.map((x) => x * RADIUS);
    }
    const s = [random(), random(), random()];
    for (let p = 0; p < POINTS; p += 1) {
      const i = w * POINTS + p;
      const a = (p / POINTS) * Math.PI * 2;
      for (let d = 0; d < 3; d += 1) {
        position[i * 3 + d] = c[d]! + Math.cos(a) * u[d]! + Math.sin(a) * v[d]!;
        seed[i * 3 + d] = s[d]!;
      }
      // Each point joined to the next, the last back to the first.
      index[i * 2] = i;
      index[i * 2 + 1] = w * POINTS + ((p + 1) % POINTS);
    }
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.BufferAttribute(position, 3));
  geometry.setAttribute('aSeed', new T.BufferAttribute(seed, 3));
  geometry.setIndex(new T.BufferAttribute(index, 1));
  return geometry;
}

export function Orb({ stage = 'neat', size = 1, opacity = 0.5, className }: {
  /** Which still state it is drawn in. */
  stage?: 'neat' | 'tidy';
  /** Its size against the height of the box it fills (1: about two thirds of it). */
  size?: number;
  /** How strongly its wires glow. */
  opacity?: number;
  className?: string | undefined;
}) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = host.current;
    if (element === null) return;
    let cancelled = false;
    let dispose = () => {};
    void import('three').then((T) => {
      if (cancelled) return;
      let renderer: import('three').WebGLRenderer;
      try {
        renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
      } catch {
        return; // No WebGL: the ground's glow alone.
      }
      const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
      const small = window.matchMedia('(max-width: 760px)');
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
      renderer.setClearColor(0x000000, 0);
      element.appendChild(renderer.domElement);

      const scene = new T.Scene();
      const camera = new T.PerspectiveCamera(34, 1, 0.1, 50);
      camera.position.set(0, 0, 6);
      const geometry = wires(T, small.matches ? 96 : 150, stage === 'tidy');
      const uniforms = {
        uTime: { value: 0 }, uRadius: { value: RADIUS }, uOpacity: { value: opacity },
        uCalm: { value: new T.Color('#c4b5fd') }, uCalm2: { value: new T.Color('#ede9fe') },
      };
      const material = new T.ShaderMaterial({
        vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms, transparent: true, depthWrite: false, blending: T.AdditiveBlending,
      });
      const lines = new T.LineSegments(geometry, material);
      lines.frustumCulled = false;
      scene.add(lines);

      let clock = 0;
      const render = () => {
        lines.rotation.y = clock * 0.09;
        lines.rotation.x = 0.32 + Math.sin(clock * 0.13) * 0.08 - (stage === 'tidy' ? 0.18 : 0);
        uniforms.uTime.value = clock;
        renderer.render(scene, camera);
      };
      const place = () => {
        const width = element.clientWidth;
        const height = element.clientHeight;
        renderer.setSize(width, height, false);
        camera.aspect = width / Math.max(1, height);
        camera.updateProjectionMatrix();
        // Sized to the screen's height: on a phone, wider than the screen and cut off at its sides, so it still shows above
        // and below a card that fills the width.
        lines.scale.setScalar(size * (camera.aspect < 0.8 ? 0.9 : 1));
        render();
      };
      place();
      requestAnimationFrame(() => element.classList.add(styles.shown!));
      const observer = new ResizeObserver(place);
      observer.observe(element);

      let frame = 0;
      let last = performance.now();
      const draw = (now: number) => {
        clock += Math.min(0.05, (now - last) / 1000);
        last = now;
        render();
        frame = requestAnimationFrame(draw);
      };
      // It turns only while it can be seen and motion is welcome; otherwise it holds still where it is.
      const run = () => {
        if (frame === 0 && document.visibilityState === 'visible' && !calm.matches) {
          last = performance.now();
          frame = requestAnimationFrame(draw);
        } else if (frame !== 0 && (document.visibilityState !== 'visible' || calm.matches)) {
          cancelAnimationFrame(frame);
          frame = 0;
        }
      };
      document.addEventListener('visibilitychange', run);
      calm.addEventListener('change', run);
      run();

      dispose = () => {
        cancelAnimationFrame(frame);
        document.removeEventListener('visibilitychange', run);
        calm.removeEventListener('change', run);
        observer.disconnect();
        geometry.dispose();
        material.dispose();
        renderer.dispose();
        renderer.domElement.remove();
      };
    });
    return () => {
      cancelled = true;
      dispose();
    };
  }, [stage, size, opacity]);

  return <div ref={host} className={[styles.orb, className].filter(Boolean).join(' ')} aria-hidden="true" />;
}
