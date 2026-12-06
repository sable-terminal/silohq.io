// The company: why Silo exists, how we work, and who is building it. The team's words are from the commercial playbook.

import Link from 'next/link';
import { Closing } from '../shared/closing.view.tsx';
import { PageHead } from '../shared/pageParts.view.tsx';
import p from '../shared/page.view.module.css';
import s from './company.view.module.css';

const PRINCIPLES = [
  ['Build on what you have', 'Your systems stay. Silo makes them work together rather than asking you to replace them.'],
  ['Show the evidence', 'An answer is only useful if it can be checked, so every answer says where it came from.'],
  ['Keep people in control', 'Silo proposes; people decide. Nothing changes in your systems without the approval you require.'],
  ['Say exactly what is true', 'We describe Silo as it is today, and say plainly what is built, what is tested and what is still to come.'],
] as const;

const TEAM = [
  {
    name: 'Tommy Rowe',
    role: 'Co-founder, Chief Executive and Chief Technical Officer',
    bio: 'Designed and built the Silo platform, including the server, web client and agent. Previously worked in UK space and defence engineering, leading electronic component engineering on satellite programmes.',
  },
  {
    name: 'Chris Thomson',
    role: 'Co-founder, Chief Operations and Commercial Officer',
    bio: 'Leads commercial development and go-to-market. Previously worked in manufacturing technology introduction at a UK defence prime contractor, with experience in project management and operational risk.',
  },
  { name: 'Nick Fuller', role: 'Executive Defence Advisor', bio: undefined },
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

      <section id="team" className={[p.section, p.tinted].join(' ')} aria-labelledby="team-title">
        <div className={p.container}>
          <div className={p.sectionHead}>
            <p className={p.eyebrow}>Founding team</p>
            <h2 id="team-title" className={p.h2}>The people building Silo.</h2>
            <p className={p.lead}>Silo Technologies Ltd is a UK company, built by people from UK space, defence and manufacturing engineering.</p>
          </div>
          <ul className={p.cards}>
            {TEAM.map((person) => (
              <li key={person.name} className={p.card}>
                <h3 className={s.name}>{person.name}</h3>
                <p className={p.cardLabel}>{person.role}</p>
                {person.bio !== undefined ? <p className={p.small}>{person.bio}</p> : null}
              </li>
            ))}
          </ul>
          <p className={s.contact}>To talk to us, <Link href="/contact" className={p.inlineLink}>send us a note</Link>.</p>
        </div>
      </section>

      <Closing />
    </main>
  );
}
