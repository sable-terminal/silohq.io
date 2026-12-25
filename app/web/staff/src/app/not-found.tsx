import type { Metadata } from 'next';
import Link from 'next/link';
import { EntryFrame } from '../../../src/views/entry/frame.view.tsx';

export const metadata: Metadata = { title: 'No such page' };

export default function NotFound() {
  return (
    <EntryFrame title="There is no page here" intro="The address may be mistyped, or the page may have moved."
      foot={<><Link href="/">Organisations</Link><Link href="/sign-in/">Sign in</Link></>} />
  );
}
