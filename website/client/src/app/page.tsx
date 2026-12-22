import type { Metadata } from 'next';
import { Home } from '../views/home/home.view.tsx';

export const metadata: Metadata = { alternates: { canonical: '/' } };

export default function HomePage() {
  return <Home />;
}
