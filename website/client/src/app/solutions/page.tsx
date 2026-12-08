import type { Metadata } from 'next';
import { Solutions } from '../../views/solutions/solutions.view.tsx';

const description = 'Silo is one platform that adapts to your organisation. Explore how it supports manufacturing, aerospace and defence, logistics, financial services, energy, life sciences, construction, retail and the public sector.';

export const metadata: Metadata = {
  title: 'Solutions by industry',
  description,
  alternates: { canonical: '/solutions' },
  openGraph: { title: 'Solutions by industry · Silo', description, url: '/solutions', images: '/opengraph-image' },
};

export default function Page() {
  return <Solutions />;
}
