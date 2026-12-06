// The Silo website. Styles are CSS modules and one global sheet: no Tailwind.

import type { NextConfig } from 'next';

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Type checking is `npm run typecheck` (TypeScript 7, as the app's), not the build's.
  typescript: { ignoreBuildErrors: true },
  turbopack: { root: import.meta.dirname },
};

export default config;
