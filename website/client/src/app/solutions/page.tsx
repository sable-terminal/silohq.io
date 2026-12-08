import type { Metadata } from 'next';
import { Solutions } from '../../views/solutions/solutions.view.tsx';

export const metadata: Metadata = {
  title: 'Solutions',
  description: 'Silo across enterprise operations, manufacturing, engineering, logistics, construction, energy and defence: the work that crosses your systems, done with control.',
  alternates: { canonical: '/solutions' },
  openGraph: { title: 'Solutions · Silo', description: 'Silo across enterprise operations, manufacturing, engineering, logistics, construction, energy and defence: the work that crosses your systems, done with control.', url: '/solutions', images: '/opengraph-image' },
};

export default function Page() {
  return <Solutions />;
}
