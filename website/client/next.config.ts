// The Silo website. Styles are CSS modules and one global sheet: no Tailwind. The enquiry form posts to /api/v1/...,
// which this server passes to the website server (WEBSITE_API_ORIGIN, by default the one on this machine).

import type { NextConfig } from 'next';

const api = process.env.WEBSITE_API_ORIGIN ?? 'http://127.0.0.1:4300';

const config: NextConfig = {
  reactStrictMode: true,
  // Hosted on Cloud Run as one self-contained server (website/client/Dockerfile).
  output: 'standalone',
  poweredByHeader: false,
  // No development badge in the corner: it is not part of the site and was taken for part of it.
  devIndicators: false,
  // Type checking is `npm run typecheck` (TypeScript 7, as the app's), not the build's.
  typescript: { ignoreBuildErrors: true },
  turbopack: { root: import.meta.dirname },
  // The previous site's pages (to 22 Dec 2026) lead to their nearest page now, so links to them still land somewhere.
  async redirects() {
    return [
      { source: '/platform', destination: '/solution', permanent: true },
      { source: '/solutions', destination: '/solution', permanent: true },
      { source: '/solutions/:industry', destination: '/solution', permanent: true },
      { source: '/security', destination: '/solution#capabilities', permanent: true },
      { source: '/company', destination: '/team', permanent: true },
      { source: '/contact', destination: '/#talk', permanent: true },
      { source: '/consultation', destination: '/#talk', permanent: true },
    ];
  },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${api}/api/:path*` }];
  },
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'X-Frame-Options', value: 'DENY' },
      ],
    }];
  },
};

export default config;
