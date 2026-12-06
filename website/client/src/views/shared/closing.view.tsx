// The close of every page: the conversion, then the brand line. Enterprise conversations only, so the one action is a
// demonstration; founding customer partners are welcomed, and no price is published.

import { LinkButton } from '../../components/button.component.tsx';
import { DEMO_HREF, SITE } from '../../utils/site.util.ts';
import s from './closing.view.module.css';

export function Closing() {
  return (
    <section className={s.wrap} aria-labelledby="closing-title">
      <div className={s.container}>
        <div className={s.closing}>
          <div className={s.glow} aria-hidden="true" />
          <div className={s.inner}>
            <h2 id="closing-title" className={s.title}>Your organisation already has the intelligence. <span className={s.accent}>It’s time to unlock it.</span></h2>
            <p className={s.lead}>Discover what becomes possible when your systems, information and people work together.</p>
            <LinkButton href={DEMO_HREF} variant="light" arrow>Book a demonstration</LinkButton>
            <p className={s.partners}>Now welcoming founding customer partners.</p>
            <p className={s.tagline}>{SITE.tagline}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
