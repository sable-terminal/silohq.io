// The close of every page: the conversion, as a coloured card (after the Gro site's, 8 Dec 2026); the brand line is the
// footer's. Enterprise conversations only, so the one action is a demonstration; founding customer partners are
// welcomed, and no price is published.

import { LinkButton } from '../../components/button.component.tsx';
import { DEMO_HREF } from '../../utils/site.util.ts';
import s from './closing.view.module.css';

interface ClosingProps {
  title?: string;
  lead?: string;
  /** Where the demonstration is booked from: the contact page, or it with the industry the person came from. */
  href?: string;
}

export function Closing({
  title = 'A more intelligent way to operate your organisation.',
  lead = 'Bring your systems, information and people together. Solve problems faster, make decisions with confidence and turn intelligence into meaningful action.',
  href = DEMO_HREF,
}: ClosingProps) {
  return (
    <section className={s.wrap} aria-labelledby="closing-title">
      <div className={s.container}>
        <div className={s.closing}>
          <span className={s.disc} aria-hidden="true" />
          <span className={s.ring} aria-hidden="true" />
          <span className={s.spark} aria-hidden="true" />
          <div className={s.inner}>
            <h2 id="closing-title" className={s.title}>{title}</h2>
            <p className={s.lead}>{lead}</p>
            <LinkButton href={href} variant="light" arrow>Book a demonstration</LinkButton>
            <p className={s.partners}>Now welcoming founding customer partners.</p>
          </div>
        </div>
      </div>
    </section>
  );
}
