import type { Metadata } from 'next';
import { Contact } from '../../views/contact/contact.view.tsx';

export const metadata: Metadata = {
  title: 'Book a demonstration',
  description: 'Book a demonstration of Silo, or talk to us about a founding customer pilot.',
  alternates: { canonical: '/contact' },
  openGraph: { title: 'Book a demonstration · Silo', description: 'Book a demonstration of Silo, or talk to us about a founding customer pilot.', url: '/contact', images: '/opengraph-image' },
};

export default function Page() {
  return <Contact />;
}
