'use client';

// A page the person may not use at all, reached by a link or its address (ENG-780): said once, in words, with who can give
// it, instead of each of its parts refusing in turn. Such pages are not listed in the sidebar, an area's tabs or Settings.
// What counts: the area is one the rail says is not open to them (the sidebar does not list it), or the section gate's rule
// (none of the permissions its reads need is held anywhere).

import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { EmptyState } from '../components/states.component.tsx';
import { refusalWords, useHeldPermissions } from '../data/query.data.ts';
import { placeOf } from '../navigation/places.navigation.ts';
import { useWorkspace } from './context.shell.tsx';
import { useSectionGate } from './sidebar.shell.tsx';

export function PageGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const gate = useSectionGate();
  const workspace = useWorkspace();
  const { index, superAdmins, known } = useHeldPermissions();
  const where = placeOf(pathname);
  if (where === undefined || where.kind === 'account') return children;
  const item = where.kind === 'section' ? workspace.rail.find((r) => r.item === where.area.id) : undefined;
  const closed = item !== undefined && !item.available && item.needs !== null && known
    ? refusalWords(index.get(item.needs.permissions[0] ?? ''), superAdmins) : undefined;
  const why = closed ?? gate(where.place);
  if (why === undefined) return children;
  return (
    <div role="status" data-page-refused="true">
      <EmptyState icon="lock" kind="none" title={`${where.place.label} is not part of your role`}>{why}</EmptyState>
    </div>
  );
}
