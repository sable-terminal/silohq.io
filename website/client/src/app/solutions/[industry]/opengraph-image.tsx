// The picture shown when an industry page is shared: the industry, its headline and the brand line, on Silo's ink.

import { ImageResponse } from 'next/og';
import { INDUSTRIES, industryOf } from '../../../content/industries.content.ts';

export const alt = 'Silo: intelligence without boundaries.';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export function generateStaticParams() {
  return INDUSTRIES.map((i) => ({ industry: i.slug }));
}

export default async function Image({ params }: { params: Promise<{ industry: string }> }) {
  const industry = industryOf((await params).industry);
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: 80,
        background: 'radial-gradient(60% 80% at 75% 0%, rgba(109,40,217,0.55), rgba(20,20,22,0) 70%), #141416', color: '#ffffff' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 24 }}>
          <div style={{ display: 'flex', fontSize: 44, fontWeight: 700, letterSpacing: -1 }}>Silo<span style={{ color: '#a78bfa' }}>.</span></div>
          <div style={{ display: 'flex', fontSize: 26, color: '#a78bfa', textTransform: 'uppercase', letterSpacing: 2 }}>{industry?.name ?? 'Solutions'}</div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <div style={{ display: 'flex', fontSize: 68, fontWeight: 700, letterSpacing: -2, lineHeight: 1.05 }}>
            {industry === undefined ? 'One platform. Endless applications.' : `${industry.hero.title} ${industry.hero.accent}`}
          </div>
          <div style={{ fontSize: 28, color: 'rgba(255,255,255,0.7)' }}>Intelligence without boundaries.</div>
        </div>
      </div>
    ),
    size,
  );
}
