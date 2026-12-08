'use client';

// The area's own address: sent on to its first section.

import { Suspense } from 'react';
import { AreaRedirect } from '../../../views/section.view.tsx';

export default function Page() {
  return <Suspense fallback={null}><AreaRedirect area="work" tabs={{ skills: 'skills/' }} byParam={{ run: 'runs/', skill: 'skills/' }} fallback="runs/" /></Suspense>;
}
