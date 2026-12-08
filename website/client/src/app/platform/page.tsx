import type { Metadata } from 'next';
import { Platform } from '../../views/platform/platform.view.tsx';

export const metadata: Metadata = {
  title: 'Platform',
  description: 'How Silo connects your existing systems, models your organisation, and lets people investigate, simulate and carry out work across it with control.',
  alternates: { canonical: '/platform' },
  openGraph: { title: 'Platform · Silo', description: 'How Silo connects your existing systems, models your organisation, and lets people investigate, simulate and carry out work across it with control.', url: '/platform', images: '/opengraph-image' },
};

export default function Page() {
  return <Platform />;
}
