import type { Metadata } from 'next';
import { Solution } from '../../views/solution/solution.view.tsx';

const description = 'Silo connects existing technology, establishes a unified understanding of an organisation and provides an adaptive working environment in which its people can investigate, build, simulate and act.';

export const metadata: Metadata = {
  title: 'The solution',
  description,
  alternates: { canonical: '/solution' },
  openGraph: { title: 'The solution · Silo', description, url: '/solution', images: '/opengraph-image' },
};

export default function Page() {
  return <Solution />;
}
