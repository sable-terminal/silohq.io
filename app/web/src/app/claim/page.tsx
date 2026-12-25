import type { Metadata } from 'next';
import { ClaimOrganisation } from '../../views/entry/claimOrganisation.view.tsx';

export const metadata: Metadata = { title: 'Set up your organisation' };

export default function Page() {
  return <ClaimOrganisation />;
}
