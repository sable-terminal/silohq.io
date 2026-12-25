'use client';

// Developer Mode's pages moved from Account to the Developer area (D-45 a, ENG-749): an old address, bookmarked or in a guide,
// is sent on to the page that holds it now, its parameters kept.

import { Suspense } from 'react';
import { AreaRedirect } from '../../../../views/section.view.tsx';

export default function Page() {
  return <Suspense fallback={null}><AreaRedirect area="developer" tabs={{}} fallback="code-examples/" param="moved" /></Suspense>;
}
