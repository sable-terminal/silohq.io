'use client';

import type { ReactNode } from 'react';
import { ACCOUNT } from '../../../navigation/account.navigation.ts';
import { useListedPlace } from '../../../shell/listed.shell.ts';
import { SettingsFrame } from '../../../views/settings/frame.view.tsx';

export default function Layout({ children }: { children: ReactNode }) {
  const listed = useListedPlace();
  return <SettingsFrame title="Account" groups={[{ label: 'Account', items: ACCOUNT.filter(listed) }]}>{children}</SettingsFrame>;
}
