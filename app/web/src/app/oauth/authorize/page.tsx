import type { Metadata } from 'next';
import { OAuthAuthorise } from '../../../views/entry/oauth.view.tsx';

export const metadata: Metadata = { title: 'Sign in to a tool' };

export default function Page() {
  return <OAuthAuthorise />;
}
