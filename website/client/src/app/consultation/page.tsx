import type { Metadata } from 'next';
import { Consultation } from '../../views/consultation/consultation.view.tsx';

const description = 'Book a complimentary 30-minute consultation with Silo’s leadership team: bring a business challenge, and leave with practical recommendations and next steps.';

export const metadata: Metadata = {
  title: 'Complimentary consultation',
  description,
  alternates: { canonical: '/consultation' },
  openGraph: { title: 'Complimentary consultation · Silo', description, url: '/consultation', images: '/opengraph-image' },
};

export default function Page() {
  return <Consultation />;
}
