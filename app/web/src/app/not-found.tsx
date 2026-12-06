import type { Metadata } from 'next';
import Link from 'next/link';
import { EntryFrame } from '../views/entry/frame.view.tsx';

// Walkthrough, 6 Dec 2026: an address that is no page showed the framework's bare 404, its inline styles blocked by
// Silo's own policy, with no way back. Silo's own page instead: what happened, and the way home.
export const metadata: Metadata = { title: 'No such page' };

export default function NotFound() {
  return (
    <EntryFrame title="There is no page here" intro="The address may be mistyped, or the page may have moved. Nothing has changed in your organisation."
      foot={<><Link href="/">Go to Home</Link><Link href="/sign-in/">Sign in</Link></>} />
  );
}
