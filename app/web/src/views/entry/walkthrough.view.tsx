'use client';

// The walkthrough video (ENG-771): Silo shown end to end before anyone signs up, from the sign-up's first card and its plan
// step. The video and its captions are files of the web client itself (public/walkthrough/), served by the gateway with
// byte ranges so the player can seek; nothing is fetched from anywhere else. Its captions are on from the start. The link
// shows only in a build that has the video (next.config.ts): one without it offers nothing that would open an empty player.

import { useState } from 'react';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import own from './signUp.view.module.css';

export const WALKTHROUGH = {
  video: '/walkthrough/silo-walkthrough.webm',
  captions: '/walkthrough/silo-walkthrough.vtt',
  /** As the link says it. */
  length: '3 minutes',
} as const;

/** Whether this build has the video (next.config.ts). */
// Dot access, which the build replaces with the value.
export const HAS_WALKTHROUGH = process.env.NEXT_PUBLIC_SILO_WALKTHROUGH === '1';

/** A link that opens the walkthrough in a dialog, where this build has one. */
export function WalkthroughLink({ label = 'Watch a video walkthrough' }: { label?: string }) {
  const [open, setOpen] = useState(false);
  if (!HAS_WALKTHROUGH) return null;
  return (
    <>
      <Button variant="link" size="sm" onClick={() => setOpen(true)} aria-haspopup="dialog">{label}</Button>
      <Dialog open={open} onClose={() => setOpen(false)} size="xl" title="Silo in a few minutes"
        description="Connecting a system, asking a question, finding what goes wrong and fixing it, on a demonstration organisation with made-up data.">
        {open ? (
          <video className={own.video} controls playsInline preload="metadata" src={WALKTHROUGH.video}>
            <track kind="captions" src={WALKTHROUGH.captions} srcLang="en" label="English" default />
          </video>
        ) : null}
        <p className={own.note}>Captions are on. About {WALKTHROUGH.length}.</p>
      </Dialog>
    </>
  );
}
