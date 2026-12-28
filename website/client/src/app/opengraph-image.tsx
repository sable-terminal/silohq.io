// The picture shown when a page of the site is shared: the brand line on Silo's ink, with the violet glow.

import { ImageResponse } from 'next/og';

export const alt = 'Silo: intelligence without boundaries.';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function Image() {
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: 80,
        background: 'radial-gradient(60% 80% at 75% 0%, rgba(109,40,217,0.55), rgba(20,20,22,0) 70%), #141416', color: '#ffffff' }}>
        <div style={{ display: 'flex', fontSize: 44, fontWeight: 700, letterSpacing: -1 }}>
          Silo<span style={{ color: '#a78bfa' }}>.</span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <div style={{ fontSize: 84, fontWeight: 700, letterSpacing: -3, lineHeight: 1 }}>Intelligence without boundaries.</div>
          <div style={{ fontSize: 28, color: 'rgba(255,255,255,0.7)' }}>Connect the systems you already use. One place to do the work, spot costly problems earlier and test decisions before acting.</div>
        </div>
      </div>
    ),
    size,
  );
}
