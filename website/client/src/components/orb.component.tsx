'use client';

// The orb (ENG-704, 22 December 2026): a sphere of glowing wire drawn behind the page with three.js, which tells the home
// page's story as it is scrolled. At the top it is neat, its wires wound evenly round it; through "The problem" it
// tangles; through "The solution" it settles into an ordered lattice of rings and meridians. Silo's own code: every
// wire's path is worked out on the graphics card from its two shapes (neat and tidy), and noise pulls it into the
// tangle, so the page stays smooth.
//
// - `stops` names the page's sections and the stage each stands for (0 neat, 1 tangled, 2 tidy); the stage follows the
//   section in the middle of the screen, eased. A fixed `stage` draws one state (an inner page's header).
// - Over a white section (one marked `data-orb-light`) the same wires are drawn in ink, in the brand's violet, instead of
//   glowing: each pixel takes the style of the ground behind it, so the change runs exactly along the section's edge as
//   it scrolls past (ENG-705).
// - It rests when its tab is hidden, holds still (following the scroll alone) for people who ask for less motion, and
//   draws nothing where the browser has no WebGL.

import { useEffect, useRef } from 'react';
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, Color, Group, LineSegments, NormalBlending, PerspectiveCamera, Scene, ShaderMaterial,
  Vector4, WebGLRenderer,
} from 'three';
import styles from './orb.component.module.css';

export interface OrbStop { id: string; stage: number }

const RADIUS = 1.25;
const POINTS = 220;

// 3D simplex noise: Ashima Arts and Stefan Gustavson's public implementation (MIT licence).
const NOISE = /* glsl */ `
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y + vec4(0.0, i1.y, i2.y, 1.0)) + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}
`;

const VERTEX = /* glsl */ `
uniform float uTime;
uniform float uMess;
uniform float uOrder;
uniform float uRadius;
attribute float aT;
attribute vec3 aNeatU;
attribute vec3 aNeatV;
attribute vec3 aTidyC;
attribute vec3 aTidyU;
attribute vec3 aTidyV;
attribute vec3 aSeed;
varying float vAlpha;
varying float vHue;
${NOISE}
void main() {
  float a = aT * 6.28318530718;
  vec3 neat = uRadius * (cos(a) * aNeatU + sin(a) * aNeatV);
  vec3 tidy = aTidyC + cos(a) * aTidyU + sin(a) * aTidyV;
  vec3 base = mix(neat, tidy, uOrder);
  vec3 out_ = normalize(base + 1e-5);
  // The tangle: each wire pulled by slow noise, coarse and fine, and thrown in and out from the centre.
  vec3 q = base * 1.15 + aSeed * 5.0 + vec3(0.0, uTime * 0.12, uTime * 0.05);
  vec3 coarse = vec3(snoise(q), snoise(q + 31.7), snoise(q + 57.3));
  vec3 fine = vec3(snoise(q * 3.1 + 11.0), snoise(q * 3.1 + 23.0), snoise(q * 3.1 + 41.0));
  float throwOut = snoise(vec3(aT * 5.0, aSeed.x * 9.0, uTime * 0.08));
  vec3 pos = base + uMess * uRadius * (coarse * 0.62 + fine * 0.16 + out_ * throwOut * 0.42);
  // At rest it breathes.
  pos += out_ * uRadius * 0.012 * sin(uTime * 0.9 + aSeed.y * 6.28318530718);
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
uniform vec3 uTangle;
uniform float uMess;
uniform float uOpacity;
// The white sections on screen, as two bands (bottom and top of each, in the drawing's pixels from its foot), and which
// side of them this drawing keeps: 0 outside them (glowing), 1 inside them (ink).
uniform vec4 uLight;
uniform float uSide;
varying float vAlpha;
varying float vHue;
void main() {
  float y = gl_FragCoord.y;
  float inLight = max(step(uLight.x, y) * step(y, uLight.y), step(uLight.z, y) * step(y, uLight.w));
  if (abs(inLight - uSide) > 0.5) discard;
  vec3 colour = mix(uCalm, uCalm2, vHue);
  colour = mix(colour, uTangle, uMess * 0.55);
  gl_FragColor = vec4(colour, vAlpha * uOpacity);
}
`;

/** A seeded random, so the orb is the same on every visit. */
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

/** The wires: each a circle when neat (wound round the sphere) and a ring or meridian when tidy. */
function wires(count: number): BufferGeometry {
  const random = seeded(20261222);
  const vertices = count * POINTS;
  const at = new Float32Array(vertices);
  const neatU = new Float32Array(vertices * 3);
  const neatV = new Float32Array(vertices * 3);
  const tidyC = new Float32Array(vertices * 3);
  const tidyU = new Float32Array(vertices * 3);
  const tidyV = new Float32Array(vertices * 3);
  const seed = new Float32Array(vertices * 3);
  const position = new Float32Array(vertices * 3);
  const index = new Uint32Array(count * POINTS * 2);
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
    // Tidy: rings of latitude, evenly spaced, then meridians, evenly turned.
    let c = [0, 0, 0];
    let tu: number[];
    let tv: number[];
    if (w < rings) {
      const y = RADIUS * 0.96 * (-1 + (2 * (w + 0.5)) / rings);
      const r = Math.sqrt(Math.max(0, RADIUS * RADIUS - y * y));
      c = [0, y, 0];
      tu = [r, 0, 0];
      tv = [0, 0, r];
    } else {
      const phi = (Math.PI * (w - rings)) / meridians;
      tu = [RADIUS * Math.cos(phi), 0, RADIUS * Math.sin(phi)];
      tv = [0, RADIUS, 0];
    }
    const s = [random(), random(), random()];
    for (let p = 0; p < POINTS; p += 1) {
      const i = w * POINTS + p;
      const t = p / POINTS;
      at[i] = t;
      for (let d = 0; d < 3; d += 1) {
        neatU[i * 3 + d] = u[d]!;
        neatV[i * 3 + d] = v[d]!;
        tidyC[i * 3 + d] = c[d]!;
        tidyU[i * 3 + d] = tu[d]!;
        tidyV[i * 3 + d] = tv[d]!;
        seed[i * 3 + d] = s[d]!;
        position[i * 3 + d] = RADIUS * (Math.cos(t * Math.PI * 2) * u[d]! + Math.sin(t * Math.PI * 2) * v[d]!);
      }
      // Each point joined to the next, the last back to the first: a closed wire.
      index[i * 2] = i;
      index[i * 2 + 1] = w * POINTS + ((p + 1) % POINTS);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('aT', new BufferAttribute(at, 1));
  geometry.setAttribute('aNeatU', new BufferAttribute(neatU, 3));
  geometry.setAttribute('aNeatV', new BufferAttribute(neatV, 3));
  geometry.setAttribute('aTidyC', new BufferAttribute(tidyC, 3));
  geometry.setAttribute('aTidyU', new BufferAttribute(tidyU, 3));
  geometry.setAttribute('aTidyV', new BufferAttribute(tidyV, 3));
  geometry.setAttribute('aSeed', new BufferAttribute(seed, 3));
  geometry.setIndex(new BufferAttribute(index, 1));
  return geometry;
}

/** The stage the page stands at: the stops either side of the screen's middle, and how far between them. */
function stageOf(stops: readonly OrbStop[]): number {
  const middle = window.innerHeight / 2;
  const at = stops.map((s) => {
    const el = document.getElementById(s.id);
    if (el === null) return undefined;
    const box = el.getBoundingClientRect();
    return { stage: s.stage, centre: box.top + Math.min(box.height, window.innerHeight) / 2 };
  }).filter((x): x is { stage: number; centre: number } => x !== undefined);
  if (at.length === 0) return 0;
  if (middle <= at[0]!.centre) return at[0]!.stage;
  for (let i = 0; i < at.length - 1; i += 1) {
    const a = at[i]!;
    const b = at[i + 1]!;
    if (middle <= b.centre) {
      const f = (middle - a.centre) / Math.max(1, b.centre - a.centre);
      const eased = f * f * (3 - 2 * f);
      return a.stage + (b.stage - a.stage) * eased;
    }
  }
  return at[at.length - 1]!.stage;
}

export function Orb({ stops, stage, placement = 'right', size = 1, className }: {
  stops?: readonly OrbStop[] | undefined;
  /** A fixed stage, for an orb that does not follow the scroll. */
  stage?: number | undefined;
  /** Where it sits: to the right of the words, or in the middle behind them. */
  placement?: 'right' | 'centre';
  /** Its size against the height it is drawn in (1 on the home page; smaller beside an inner page's opening). */
  size?: number;
  className?: string | undefined;
}) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = host.current;
    if (element === null) return;
    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    } catch {
      return; // No WebGL: the page reads the same without the orb.
    }
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
    const small = window.matchMedia('(max-width: 760px)');
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
    renderer.setClearColor(0x000000, 0);
    element.appendChild(renderer.domElement);

    const scene = new Scene();
    const camera = new PerspectiveCamera(34, 1, 0.1, 50);
    camera.position.set(0, 0, 6);
    const geometry = wires(small.matches ? 96 : 150);
    // One set of moving values for both drawings; each has its own colours, blending and side of the white sections.
    const shared = {
      uTime: { value: 0 }, uMess: { value: 0 }, uOrder: { value: 0 }, uRadius: { value: RADIUS }, uLight: { value: new Vector4(-1, -1, -1, -1) },
    };
    const glow = new ShaderMaterial({
      vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true, depthWrite: false, blending: AdditiveBlending,
      uniforms: {
        ...shared, uOpacity: { value: 0.55 }, uSide: { value: 0 },
        uCalm: { value: new Color('#c4b5fd') }, uCalm2: { value: new Color('#ede9fe') }, uTangle: { value: new Color('#f472b6') },
      },
    });
    const ink = new ShaderMaterial({
      vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true, depthWrite: false, blending: NormalBlending,
      uniforms: {
        ...shared, uOpacity: { value: 0.5 }, uSide: { value: 1 },
        uCalm: { value: new Color('#6d28d9') }, uCalm2: { value: new Color('#4c1d95') }, uTangle: { value: new Color('#db2777') },
      },
    });
    const orb = new Group();
    for (const material of [glow, ink]) {
      const lines = new LineSegments(geometry, material);
      lines.frustumCulled = false;
      orb.add(lines);
    }
    scene.add(orb);
    const whites = Array.from(document.querySelectorAll<HTMLElement>('[data-orb-light]'));

    const place = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      renderer.setSize(width, height, false);
      camera.aspect = width / Math.max(1, height);
      camera.updateProjectionMatrix();
      // To the right of the words on a wide screen; behind them, in the middle, on a narrow one.
      const halfWidth = Math.tan((camera.fov * Math.PI) / 360) * camera.position.z * camera.aspect;
      const right = placement === 'right' && camera.aspect > 1.05;
      const scale = (right ? 1 : camera.aspect < 0.8 ? 0.82 : 0.95) * size;
      // On the right, its edge sits exactly on the right edge of the page's words (the container's, as the header's
      // button does): the container's edge found from the page's own measures, then the sphere's outline as the camera
      // sees it set against it.
      let x = 0;
      if (right) {
        const root = getComputedStyle(document.documentElement);
        const max = parseFloat(root.getPropertyValue('--max')) || 1320;
        const gutter = parseFloat(root.getPropertyValue('--gutter')) || 40;
        const page = document.documentElement.clientWidth;
        const edge = (page + Math.min(max, page)) / 2 - gutter - element.getBoundingClientRect().left;
        const target = ((edge / Math.max(1, width)) * 2 - 1) * halfWidth;
        // Off to the side, a sphere seen through a camera stretches outward, so its right edge is found as the camera
        // sees it (the direction to its centre turned by its apparent radius) and the centre moved until that edge
        // meets the line.
        const d = camera.position.z;
        const radius = RADIUS * scale;
        const edgeOf = (cx: number) => d * Math.tan(Math.atan(cx / d) + Math.asin(radius / Math.hypot(cx, d)));
        let lo = target - 3 * radius;
        let hi = target;
        for (let i = 0; i < 40; i += 1) {
          const mid = (lo + hi) / 2;
          if (edgeOf(mid) > target) hi = mid; else lo = mid;
        }
        x = lo;
      }
      orb.position.x = x;
      orb.scale.setScalar(scale);
      // Behind the words (a narrow screen) it is fainter, so they read clearly over it.
      glow.uniforms['uOpacity']!.value = right ? 0.6 : 0.22;
      ink.uniforms['uOpacity']!.value = right ? 0.5 : 0.14;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);

    let current = stage ?? (stops === undefined ? 0 : stageOf(stops));
    let frame = 0;
    let last = performance.now();
    let clock = 0;
    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (!calm.matches) clock += dt;
      const target = stage ?? (stops === undefined ? 0 : stageOf(stops));
      // Eased toward the scroll's stage, the same however fast the screen draws.
      current += (target - current) * (calm.matches ? 1 : 1 - Math.exp(-dt * 3.2));
      const mess = Math.max(0, 1 - Math.abs(current - 1));
      const order = Math.min(1, Math.max(0, current - 1));
      const smooth = (x: number) => x * x * (3 - 2 * x);
      shared.uTime.value = clock;
      shared.uMess.value = smooth(mess);
      shared.uOrder.value = smooth(order);
      // The white sections behind the drawing now, in its pixels from its foot (at most two are ever on screen).
      const box = element.getBoundingClientRect();
      const ratio = renderer.getPixelRatio();
      const bands = [-1, -1, -1, -1];
      let n = 0;
      for (const white of whites) {
        const r = white.getBoundingClientRect();
        const top = Math.max(0, r.top - box.top);
        const bottom = Math.min(box.height, r.bottom - box.top);
        if (bottom <= top || n > 2) continue;
        bands[n] = (box.height - bottom) * ratio;
        bands[n + 1] = (box.height - top) * ratio;
        n += 2;
      }
      shared.uLight.value.set(bands[0]!, bands[1]!, bands[2]!, bands[3]!);
      orb.rotation.y = clock * 0.09 + current * 0.9;
      orb.rotation.x = 0.32 + Math.sin(clock * 0.13) * 0.08 - order * 0.18;
      renderer.render(scene, camera);
      frame = requestAnimationFrame(draw);
    };
    const start = () => {
      if (frame === 0 && document.visibilityState === 'visible') {
        last = performance.now();
        frame = requestAnimationFrame(draw);
      }
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const onVisibility = () => (document.visibilityState === 'visible' ? start() : stop());
    document.addEventListener('visibilitychange', onVisibility);
    start();

    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
      observer.disconnect();
      geometry.dispose();
      glow.dispose();
      ink.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [stops, stage, placement, size]);

  return <div ref={host} className={[styles.orb, className].filter(Boolean).join(' ')} aria-hidden="true" />;
}
