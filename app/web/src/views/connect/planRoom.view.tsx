'use client';

// D405, the plan's limits before a form: what the organisation's plan allows for connecting, said at the top of a page
// before anything is filled in, with the way to more room, rather than a refusal once the form is sent. Nothing is said
// where the organisation's plan sets no limit.

import { Banner } from '../../components/banner.component.tsx';
import { LinkButton } from '../../components/button.component.tsx';
import { usePermits, useQuery } from '../../data/query.data.ts';
import { plural } from '../../utils/format.util.ts';
import styles from './connect.view.module.css';

export type PlanNeed = 'connection' | 'ai' | 'visual';

/** The plan's room for connecting, and whether it would refuse this need now. */
export function usePlanRoom(need: PlanNeed): { refused: boolean; room: ReturnType<typeof useRoom>['data'] } {
  const read = useRoom();
  const room = read.data;
  if (room === undefined || !room.gated) return { refused: false, room };
  const full = room.upgrade !== null;
  const building = need === 'ai' ? !room.builders.ai : need === 'visual' ? !room.builders.visual : false;
  // A connector written with Silo's AI is connected as it is written, so it needs a free system too.
  return { refused: building || (full && need !== 'visual'), room };
}

function useRoom() {
  const blockedOf = usePermits();
  return useQuery('readPlanRoom', blockedOf('readPlanRoom') === undefined ? {} : null, { staleMs: 60_000 });
}

export function PlanRoomNotice({ need }: { need: PlanNeed }) {
  const { room } = usePlanRoom(need);
  if (room === undefined || !room.gated) return null;
  const { used, limit } = room.connections;
  const building = need === 'ai' ? !room.builders.ai : need === 'visual' ? !room.builders.visual : false;
  if (building) {
    return (
      <Banner tone="info" title="Building connectors is included in Enterprise"
        action={<LinkButton size="sm" href="/connect/connections/?new=1">Pick a prebuilt connector</LinkButton>}>
        Your plan connects certified prebuilt connectors. Upgrade to Enterprise to build connectors for other systems, with Silo&apos;s AI or by hand.
      </Banner>
    );
  }
  if (room.upgrade !== null && limit !== null && need !== 'visual') {
    return (
      <Banner tone="warn" title="Every system on your plan is in use"
        action={<LinkButton size="sm" href="/settings/billing/">{room.upgrade === 'systems' ? 'Add systems to your plan' : 'See your plan'}</LinkButton>}>
        Your plan includes {plural(limit, 'connected system')} and {used} {used === 1 ? 'is' : 'are'} in use.{' '}
        {room.upgrade === 'systems' ? 'Add systems to your plan' : 'Upgrade to Enterprise'} to connect another; your existing connections keep working.
      </Banner>
    );
  }
  if (limit === null && !room.prebuiltOnly) return null;
  return (
    <p className={styles.muted}>
      {limit === null ? '' : `${used} of ${plural(limit, 'system')} on your plan in use. `}
      {room.prebuiltOnly ? 'Your plan connects certified prebuilt connectors.' : ''}
    </p>
  );
}
