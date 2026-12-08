'use client';

// Quiet bookkeeping for the consultation journey, on every page: the campaign tags a visit arrived with, the page before
// the current one, and a click on any call to action marked data-track. Nothing here leaves the browser by itself
// (utils/track.util.ts, utils/attribution.util.ts).

import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { rememberCampaign, rememberPrevious } from '../utils/attribution.util.ts';
import { track, type TrackEvent } from '../utils/track.util.ts';

export function Signals() {
  const pathname = usePathname();
  const last = useRef<string | null>(null);

  useEffect(() => {
    rememberCampaign(window.location.search);
    if (last.current !== null && last.current !== pathname) rememberPrevious(last.current);
    last.current = pathname;
  }, [pathname]);

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const marked = (event.target as Element | null)?.closest?.('[data-track]');
      if (marked === null || marked === undefined) return;
      track(marked.getAttribute('data-track') as TrackEvent, { placement: marked.getAttribute('data-placement') ?? undefined, origin: window.location.pathname });
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);

  return null;
}
