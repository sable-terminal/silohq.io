// The complimentary consultation (8 Dec 2026, the founders' brief): thirty minutes with a member of Silo's leadership,
// offered as a professional conversation, not a sales pitch. What it is on the left; booking it on the right.

import { Icon, type IconName } from '../../components/icon.component.tsx';
import p from '../shared/page.view.module.css';
import { Booking } from './booking.view.tsx';
import s from './consultation.view.module.css';

const INCLUDED: readonly { icon: IconName; title: string; text: string }[] = [
  { icon: 'clock', title: '30-minute private consultation', text: 'A focused conversation about your organisation, its challenges and its objectives.' },
  { icon: 'layers', title: 'Real-world expertise', text: 'Practical insights informed by experience across complex enterprise environments, engineering, technology and business.' },
  { icon: 'file', title: 'Personalised recommendations', text: 'Following your consultation, receive a summary of our findings, recommendations and suggested next steps.' },
];

export function Consultation() {
  return (
    <main id="main" className={s.page}>
      <div className={[p.container, s.layout].join(' ')}>
        <div className={s.offer}>
          <p className={p.badge}><span className={p.badgeDot} aria-hidden="true" />Complimentary consultation</p>
          <h1 className={p.h1}>Bring us a <span className={p.accent}>business challenge.</span></h1>
          <p className={p.lead}>Spend 30 minutes with a Silo expert exploring your organisation’s challenges, identifying opportunities for improvement and discussing practical ways forward.</p>
          <p className={p.text}>Our team brings together decades of experience across enterprise engineering, technology development, entrepreneurship, business growth and operational leadership.</p>
          <p className={p.text}>Whether you’re looking to improve complex business processes, connect fragmented systems or explore the potential of artificial intelligence, we’ll tailor the conversation to your organisation.</p>
          <h2 className={s.includedTitle}>What’s included</h2>
          <ul className={s.included}>
            {INCLUDED.map((item) => (
              <li key={item.title}>
                <span className={s.includedIcon}><Icon name={item.icon} size={18} /></span>
                <span><strong>{item.title}</strong>{item.text}</span>
              </li>
            ))}
          </ul>
          <p className={s.reassure}><Icon name="tick" size={15} />Completely complimentary. No obligation.</p>
        </div>
        <section className={s.booking} aria-label="Book your consultation">
          <Booking />
        </section>
      </div>
    </main>
  );
}
