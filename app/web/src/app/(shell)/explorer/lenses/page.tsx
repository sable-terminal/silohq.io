'use client';

// Lenses folded into each person's own model (4 Dec 2026): the old address opens Your model.

import { Suspense } from 'react';
import { AreaRedirect } from '../../../../views/section.view.tsx';

export default function Page() {
  return <Suspense fallback={null}><AreaRedirect area="account" tabs={{}} fallback="model/" /></Suspense>;
}
