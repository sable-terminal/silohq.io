'use client';

import { Suspense, type ReactNode } from 'react';
import { StaffShell } from '../../staff/shell.tsx';

/** Every page of the console but signing in: inside the staff frame, under a staff session. */
export default function ConsoleLayout({ children }: { children: ReactNode }) {
  return <StaffShell><Suspense>{children}</Suspense></StaffShell>;
}
