import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Footer } from '../shell/footer.shell.tsx';
import { Header } from '../shell/header.shell.tsx';
import { Signals } from '../shell/signals.shell.tsx';
import { SITE } from '../utils/site.util.ts';
import './globals.css';

const title = `${SITE.name}: intelligence without boundaries`;

export const metadata: Metadata = {
  metadataBase: new URL(SITE.url),
  title: { default: title, template: `%s · ${SITE.name}` },
  description: SITE.description,
  applicationName: SITE.name,
  openGraph: { title, description: SITE.description, siteName: SITE.name, locale: 'en_GB', type: 'website', url: '/' },
  twitter: { card: 'summary_large_image', title, description: SITE.description },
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
        <Signals />
      </body>
    </html>
  );
}
