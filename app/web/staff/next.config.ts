// The staff console (ENG-745): its own static export of the web client's design, served by the admin portal on the staff
// host (ADMIN_PORTAL_WEB_ROOT) beside the staff API under /staff/v1, never by a customer's gateway. Built from app/web
// with `npm run build:staff`, sharing the web client's components, styles and packages; it writes staff/out.

import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { NextConfig } from 'next';

// The web client's fonts and icon, served from this host too: copied on every build, so they are the web client's own.
const web = path.resolve(import.meta.dirname, '..');
const own = path.join(import.meta.dirname, 'public');
mkdirSync(path.join(own, 'fonts'), { recursive: true });
for (const file of readdirSync(path.join(web, 'public', 'fonts'))) copyFileSync(path.join(web, 'public', 'fonts', file), path.join(own, 'fonts', file));
copyFileSync(path.join(web, 'src', 'app', 'icon.svg'), path.join(own, 'icon.svg'));

const config: NextConfig = {
  output: 'export',
  trailingSlash: true,
  reactStrictMode: true,
  poweredByHeader: false,
  images: { unoptimized: true },
  // Type checking is `npm run typecheck` in app/web, which covers the console too.
  typescript: { ignoreBuildErrors: true },
  // The repository's app/ directory: the console imports the web client's components and the server's contract types.
  turbopack: { root: path.resolve(import.meta.dirname, '..', '..') },
  outputFileTracingRoot: path.resolve(import.meta.dirname, '..', '..'),
};

export default config;
