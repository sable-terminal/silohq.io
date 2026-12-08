// The company: why Silo exists, and how we work.

import { Closing } from '../shared/closing.view.tsx';
import { ConsultationBand } from '../shared/consultationOffer.view.tsx';
import { PageHead } from '../shared/pageParts.view.tsx';
import p from '../shared/page.view.module.css';
import s from './company.view.module.css';

const PRINCIPLES = [
  ['Build on what you have', 'Your systems stay. Silo makes them work together rather than asking you to replace them.'],
  ['Show the evidence', 'Intelligence is only useful if it can be checked, so every figure says where it came from.'],
  ['Keep people in control', 'Silo proposes; people decide. Nothing changes in your systems without the approval you require.'],
  ['Say exactly what is true', 'We describe Silo as it is today, and say plainly what is built, what is tested and what is still to come.'],
] as const;

export function Company() {
  return (
    <main id="main">
      <PageHead eyebrow="Company" title={<>Decisions made with <span className={p.accent}>the full picture.</span></>}
        lead="Organisations already hold the information they need. It is spread across systems that were never designed to work together, and people spend their days joining it up by hand. We are building Silo so that anyone in an organisation can understand how it works, and act on it with control." />

      <section id="mission" className={p.section} aria-labelledby="mission-title">
        <div className={p.container}>
          <div className={p.sectionHead}>
            <p className={p.eyebrow}>Mission</p>
            <h2 id="mission-title" className={p.h2}>Intelligence without boundaries, never without control.</h2>
          </div>
          <ul className={[p.cards, s.principles].join(' ')}>
            {PRINCIPLES.map(([title, text]) => (
              <li key={title} className={p.card}>
                <h3 className={p.h3}>{title}</h3>
                <p className={p.small}>{text}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <ConsultationBand title="Talk to our leadership team." placement="company"
        text="Bring a business challenge to a complimentary 30-minute conversation with Silo’s leadership. We’ll explore it with you, then send a summary of our findings and suggested next steps." />

      <Closing />
    </main>
  );
}
