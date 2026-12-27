'use client';

// ENG-763 (26 Dec 2026): the AI engineer moved to Apps and tools. The old address opens it there, its other parameters
// (an engagement, its tab, a question) kept: no parameter here names a section, so none is taken away.

import { Suspense } from 'react';
import { AreaRedirect } from '../../../../views/section.view.tsx';

export default function Page() {
  return <Suspense fallback={null}><AreaRedirect area="studio" tabs={{}} fallback="engineer/" param="section" /></Suspense>;
}
