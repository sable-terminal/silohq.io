import type { Metadata } from 'next';
import { Company } from '../../views/company/company.view.tsx';

export const metadata: Metadata = {
  title: 'Company',
  description: 'Why Silo exists, how we work, and the founding team building it.',
  alternates: { canonical: '/company' },
  openGraph: { title: 'Company · Silo', description: 'Why Silo exists, how we work, and the founding team building it.', url: '/company', images: '/opengraph-image' },
};

export default function Page() {
  return <Company />;
}
