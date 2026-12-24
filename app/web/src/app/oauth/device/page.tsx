import type { Metadata } from 'next';
import { OAuthDevice } from '../../../views/entry/oauth.view.tsx';

export const metadata: Metadata = { title: 'Connect a device' };

export default function Page() {
  return <OAuthDevice />;
}
