import type { Metadata } from 'next';
import { Team } from '../../views/team/team.view.tsx';

const description = 'Silo was founded on the belief that technology should adapt to organisations and their people, not the other way around.';

export const metadata: Metadata = {
  title: 'Our team',
  description,
  alternates: { canonical: '/team' },
  openGraph: { title: 'Our team · Silo', description, url: '/team', images: '/opengraph-image' },
};

export default function Page() {
  return <Team />;
}
