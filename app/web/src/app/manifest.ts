// The web client as an installable app (D309): a tablet or phone adds Silo to its home screen
// and it opens on its own, without the browser's bars, and receives Web Push (iOS and iPadOS
// deliver Web Push only to an app installed so). Served by the gateway as /manifest.webmanifest.

import type { MetadataRoute } from 'next';

export const dynamic = 'force-static';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'Silo',
    short_name: 'Silo',
    description: 'Silo',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#171717',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
