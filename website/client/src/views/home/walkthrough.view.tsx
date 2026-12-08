'use client';

// From question to action, as a walk through (the home page, 8 Dec 2026: closer to the Gro site's): the steps scroll by
// on the left while the screen for the one in view stays beside them; on a narrow screen each step shows its own screen
// under it. The steps and their words are the agreed copy; every screen is real Silo, a synthetic company's data.

import Image, { type StaticImageData } from 'next/image';
import { useEffect, useRef, useState } from 'react';
import s from './walkthrough.view.module.css';

export interface Step {
  id: string;
  title: string;
  text: string;
  story: string;
  image: StaticImageData;
  alt: string;
}

function Screen({ step, priority = false }: { step: Step; priority?: boolean }) {
  return (
    <div className={s.frame}>
      <div className={s.chrome} aria-hidden="true"><span /><span /><span /></div>
      <Image src={step.image} alt={step.alt} sizes="(max-width: 960px) 100vw, 640px" placeholder="blur" priority={priority} className={s.image} />
    </div>
  );
}

export function Walkthrough({ steps }: { steps: readonly Step[] }) {
  const [current, setCurrent] = useState(0);
  const refs = useRef<(HTMLLIElement | null)[]>([]);
  useEffect(() => {
    // The step whose middle is nearest the middle of the window is the one shown.
    const seen = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const at = refs.current.indexOf(e.target as HTMLLIElement);
        if (at >= 0) setCurrent(at);
      }
    }, { rootMargin: '-45% 0px -45% 0px' });
    for (const el of refs.current) if (el !== null) seen.observe(el);
    return () => seen.disconnect();
  }, []);

  return (
    <div className={s.walk}>
      <ol className={s.steps}>
        {steps.map((step, i) => (
          <li key={step.id} ref={(el) => { refs.current[i] = el; }} className={s.step} data-current={i === current ? '' : undefined}>
            <p className={s.count}><span className={s.n}>{i + 1}</span>/{steps.length}</p>
            <h3 className={s.title}>{step.title}</h3>
            <p className={s.text}>{step.text}</p>
            <p className={s.story}>{step.story}</p>
            <div className={s.inline}><Screen step={step} /></div>
          </li>
        ))}
      </ol>
      {/* Wide: the screen beside the steps (only the one in view is read out); narrow: each step's own, under it. */}
      <div className={s.aside}>
        <div className={s.sticky}>
          <div className={s.stack}>
            {steps.map((step, i) => (
              <div key={step.id} className={s.layer} data-current={i === current ? '' : undefined} aria-hidden={i === current ? undefined : true}><Screen step={step} priority={i === 0} /></div>
            ))}
          </div>
          <div className={s.dots} aria-hidden="true">{steps.map((step, i) => <span key={step.id} data-current={i === current ? '' : undefined} />)}</div>
          <p className={s.source}>Real Silo screen · synthetic company and data</p>
        </div>
      </div>
    </div>
  );
}
