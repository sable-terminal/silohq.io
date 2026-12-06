import type { Metadata } from 'next';
import { Security } from '../../views/security/security.view.tsx';

export const metadata: Metadata = {
  title: 'Security',
  description: 'How Silo keeps control: where it runs, how changes are governed, how data is handled, and who can see what.',
  alternates: { canonical: '/security' },
  openGraph: { title: 'Security · Silo', description: 'How Silo keeps control: where it runs, how changes are governed, how data is handled, and who can see what.', url: '/security', images: '/opengraph-image' },
};

export default function Page() {
  return <Security />;
}
