import type { Metadata } from 'next';
import { Privacy } from '../../views/privacy/privacy.view.tsx';

export const metadata: Metadata = {
  title: 'Privacy',
  description: 'How the Silo website handles what you send us.',
  alternates: { canonical: '/privacy' },
  openGraph: { title: 'Privacy · Silo', description: 'How the Silo website handles what you send us.', url: '/privacy', images: '/opengraph-image' },
};

export default function Page() {
  return <Privacy />;
}
