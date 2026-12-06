import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Footer } from '../shell/footer.shell.tsx';
import { Header } from '../shell/header.shell.tsx';
import { SITE } from '../utils/site.util.ts';
import './globals.css';

export const metadata: Metadata = {
  title: { default: `${SITE.name}: ${SITE.tagline.replace(/\.$/, '')}`, template: `%s · ${SITE.name}` },
  description: SITE.description,
  openGraph: { title: `${SITE.name}: ${SITE.tagline.replace(/\.$/, '')}`, description: SITE.description, siteName: SITE.name, locale: 'en_GB', type: 'website' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#ffffff',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-GB">
      <body>
        <Header />
        {children}
        <Footer />
      </body>
    </html>
  );
}
