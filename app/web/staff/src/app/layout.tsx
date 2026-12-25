import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { ThemeSync } from '../../../src/hooks/theme.hook.ts';
import '../../../src/app/globals.css';

// The staff console (ENG-745): its own build of the web client's design, served by the admin portal on the staff host,
// never by a customer's Silo.
export const metadata: Metadata = {
  title: { default: 'Silo staff', template: '%s · Silo staff' },
  description: 'Silo staff console',
  robots: { index: false, follow: false },
  icons: { icon: '/icon.svg' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  colorScheme: 'light dark',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-GB">
      <body>
        <ThemeSync />
        {children}
      </body>
    </html>
  );
}
