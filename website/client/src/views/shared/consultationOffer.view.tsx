// The complimentary consultation, offered where a person may have a challenge to bring (8 Dec 2026): a feature on the
// home page, and a band on each industry page and the company page. It sits beside the demonstration, never in place of
// it: a demonstration shows Silo; a consultation explores the person's own challenge.

import { LinkButton } from '../../components/button.component.tsx';
import { Icon, type IconName } from '../../components/icon.component.tsx';
import { consultationHref } from '../../content/consultation.content.ts';
import c from './consultationOffer.view.module.css';

const POINTS: readonly { icon: IconName; text: string }[] = [
  { icon: 'clock', text: 'Complimentary 30-minute consultation' },
  { icon: 'users', text: 'Practical, expert-led discussion' },
  { icon: 'file', text: 'Personalised recommendations afterwards' },
];

const MICROCOPY = '30 minutes. Complimentary. No obligation.';

/** The home page's: what the consultation is, beside what it includes. */
export function ConsultationFeature() {
  return (
    <section className={c.featureWrap} aria-labelledby="consultation-title">
      <div className={c.container}>
        <div className={c.feature}>
          <div className={c.featureCopy}>
            <p className={c.eyebrow}>Let’s explore what’s possible</p>
            <h2 id="consultation-title" className={c.title}>Every organisation has challenges. <span className={c.accent}>Let’s talk about yours.</span></h2>
            <p className={c.text}>Spend 30 minutes with a Silo expert exploring your business challenges, identifying opportunities and discovering practical ways to improve how your organisation operates.</p>
            <div className={c.cta}>
              <LinkButton href={consultationHref()} arrow track="consultation_cta_clicked" placement="home">Book a complimentary consultation</LinkButton>
              <p className={c.micro}>{MICROCOPY}</p>
            </div>
          </div>
          <ul className={c.points}>
            {POINTS.map((point) => (
              <li key={point.text}><span className={c.pointIcon}><Icon name={point.icon} size={20} /></span>{point.text}</li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

/** A band: a heading and a line for the page it is on, and the way in. */
export function ConsultationBand({ title, text, industry, placement }: { title: string; text: string; industry?: string; placement: string }) {
  return (
    <section className={c.bandWrap} aria-labelledby="consultation-band-title">
      <div className={c.container}>
        <div className={c.band}>
          <span className={c.bandIcon} aria-hidden="true"><Icon name="message" size={22} /></span>
          <div className={c.bandCopy}>
            <p className={c.eyebrow}>Complimentary consultation</p>
            <h2 id="consultation-band-title" className={c.bandTitle}>{title}</h2>
            <p className={c.text}>{text}</p>
          </div>
          <div className={c.bandCta}>
            <LinkButton href={consultationHref(industry)} arrow track="consultation_cta_clicked" placement={placement}>Book a complimentary consultation</LinkButton>
            <p className={c.micro}>{MICROCOPY}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
