'use client';

// The Developer area's own address: sent on to Getting started.

import { Suspense } from 'react';
import { AreaRedirect } from '../../../views/section.view.tsx';

export default function Page() {
  return <Suspense fallback={null}><AreaRedirect area="developer" tabs={{}} fallback="start/" /></Suspense>;
}
