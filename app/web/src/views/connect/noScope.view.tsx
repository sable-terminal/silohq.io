'use client';

// When no scope lets the person create a connection: a new organisation has none until someone
// makes one, and the list to choose from would otherwise be empty, saying nothing.

import Link from 'next/link';
import { Banner } from '../../components/banner.component.tsx';

export function NoScope({ scopes }: { scopes: readonly unknown[] | undefined }) {
  if (scopes === undefined || scopes.length > 0) return null;
  return (
    <Banner tone="warn" title="No scope to own it">
      A connection is owned by a scope: a team or department of your organisation. None lets you create one yet. An admin makes scopes in{' '}
      <Link href="/settings/scopes/">Settings, Scopes</Link>, or grants you connection.create in one.
    </Banner>
  );
}
