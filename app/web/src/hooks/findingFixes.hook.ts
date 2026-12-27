'use client';

// ENG-561: the fix each scan finding has (a use case asked of the AI engineer from it), read as the person may, and who is
// reading: whether they may have a finding fixed (they see the AI engineer and an engagement is running). Shared by Findings and
// Home, each finding's next step said from them (views/home/fix.view.ts).

import { useMemo } from 'react';
import { usePermit, useQuery } from '../data/query.data.ts';
import { useWorkspace } from '../shell/context.shell.tsx';
import type { FindingFix, Reader } from '../views/home/fix.view.ts';
import type { ScanFinding } from '../views/home/scan.view.ts';
import { useDirectory } from './directory.hook.ts';
import { useRefreshWhile } from './refresh.hook.ts';

// ENG-627: and while its independent checks are written, run or repaired.
const WORKING: ReadonlySet<FindingFix['status']> = new Set(['compiling', 'assuring', 'building', 'verifying', 'repairing', 'presenting']);

/** Who is reading, and whether they may have a finding fixed. */
export function useFixReader(wanted: boolean): { reader: Reader; engagementId: string | undefined; canRead: boolean } {
  const workspace = useWorkspace();
  const people = useDirectory();
  const canRead = usePermit('listFindingFixes').allowed === true;
  const engagements = useQuery('listEngagements', wanted && canRead ? {} : null, { staleMs: 60_000 });
  const found = engagements.data?.engagements;
  const engagement = found?.find((e) => e.status === 'active') ?? found?.find((e) => e.status === 'paused');
  return {
    reader: { membershipId: workspace.session.membershipId, canFix: engagement !== undefined, nameOf: people.nameOf },
    engagementId: engagement?.id, canRead,
  };
}

/** The fix of each of these scan findings, by finding id; none where none was asked for. Read again while one is being worked on. */
export function useFindingFixes(findings: readonly ScanFinding[] | undefined, canRead: boolean): Map<string, FindingFix> {
  const asked = useMemo(() => (findings ?? []).slice(0, 100).map((f) => ({ findingId: f.findingId, subject: f.subject })), [findings]);
  const read = useQuery('listFindingFixes', canRead && asked.length > 0 ? { body: { findings: asked } } : null, { keepPrevious: true, staleMs: 15_000 });
  const fixes = useMemo(() => new Map((read.data?.fixes ?? []).map((x) => [x.findingId, x.useCase])), [read.data]);
  useRefreshWhile([...fixes.values()].some((u) => WORKING.has(u.status)), read.refetch, 5000);
  return fixes;
}
