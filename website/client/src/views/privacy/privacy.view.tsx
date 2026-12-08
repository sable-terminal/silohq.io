// The website's privacy notice: what the enquiry form collects and why, who sees it, how long it is kept, and the
// person's rights. To be confirmed by the founders (and counsel) before the site is published: the retention period,
// where the website is hosted, and the company's registered details.

import Link from 'next/link';
import { SITE } from '../../utils/site.util.ts';
import p from '../shared/page.view.module.css';

export function Privacy() {
  return (
    <main id="main">
      <header className={p.head}>
        <div className={[p.container, p.narrow].join(' ')}>
          <div className={p.headInner}>
            <p className={p.badge}><span className={p.badgeDot} aria-hidden="true" />Privacy</p>
            <h1 className={p.h1}>Privacy notice</h1>
            <p className={p.lead}>How this website handles what you send us. Last updated 8 December 2026.</p>
          </div>
        </div>
      </header>

      <section className={p.section}>
        <div className={[p.container, p.narrow].join(' ')}>
          <div className={p.prose}>
            <h2>Who we are</h2>
            <p>
              This website is run by {SITE.company}
              {SITE.registration !== undefined ? <>, registered in England and Wales as company {SITE.registration.number}, at {SITE.registration.office}</> : null}.
              {' '}We are the controller of the personal information described here.
            </p>

            <h2>What we collect</h2>
            <p>When you send an enquiry, we keep what you enter: your name, work email, organisation, role if you give it, what you would like to talk about, your industry if you choose one (it is chosen for you when you start from one of our industry pages, and you can change it), your message if you write one, and when it arrived.</p>
            <p>When you book a complimentary consultation, we keep your name, work email, organisation, job title, the topic you choose, what you would like to discuss, the time you book and your time zone; the page of this website you came from, the industry page if you started from one, and any campaign tags in the link you arrived by (such as utm_source); and whether you asked for occasional updates from us.</p>
            <p>Your IP address is used briefly to limit how many enquiries or bookings can be sent from one place. It is not kept with them.</p>

            <h2>Why we use it</h2>
            <p>Only to reply to your enquiry, to arrange and prepare for your consultation, and to discuss whether Silo is right for your organisation. Our lawful basis is our legitimate interest in responding to people who contact us, and taking steps you ask for before any contract.</p>
            <p>We add you to our updates only if you ask, with the separate box when you book; you can stop them at any time. Booking never depends on it. We do not sell your information.</p>

            <h2>Who sees it</h2>
            <p>Our team. Our hosting and email providers process it on our behalf, under contract, only to store it and to deliver your enquiry to us.</p>
            <p>Consultations are scheduled with Cal.com, which receives your name, email, time zone, organisation, topic and the time you book, so it can find a time, send your calendar invitation, confirmation and reminders, and let you reschedule or cancel. What you write about your challenge stays with us and is not sent to Cal.com.</p>

            <h2>How long we keep it</h2>
            <p>For up to 24 months after our last contact with you, after which it is deleted, unless you become a customer, when our agreement with you applies.</p>

            <h2>Cookies and tracking</h2>
            <p>This website sets no cookies and uses no analytics or tracking. Its fonts are served from this website. While you visit, your browser keeps the campaign tags you arrived with and the page you were last on, only so that they can be sent with a consultation booking; they are cleared when you close the tab.</p>

            <h2>Your rights</h2>
            <p>You may ask for a copy of what we hold about you, ask us to correct or delete it, or object to how we use it. To do so, <Link href="/contact">contact us</Link>{SITE.contactEmail !== undefined ? <> or email <a href={`mailto:${SITE.contactEmail}`}>{SITE.contactEmail}</a></> : null}.</p>
            <p>If you are unhappy with how we have handled your information, you may complain to the Information Commissioner’s Office at <a href="https://ico.org.uk" rel="noopener">ico.org.uk</a>.</p>
          </div>
        </div>
      </section>
    </main>
  );
}
