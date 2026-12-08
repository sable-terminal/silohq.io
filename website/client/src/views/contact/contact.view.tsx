// Contact: the enquiry form, and what happens after it is sent. Enterprise conversations only: a demonstration, or a
// founding customer pilot on the customer's own systems. No price is published.

import { PageHead, Ticks } from '../shared/pageParts.view.tsx';
import p from '../shared/page.view.module.css';
import { EnquiryForm } from './enquiryForm.view.tsx';
import s from './contact.view.module.css';

export function Contact() {
  return (
    <main id="main">
      <PageHead eyebrow="Contact" title={<>See Silo with <span className={p.accent}>your own challenges.</span></>}
        lead="Tell us a little about your organisation and what you would like to explore. We will arrange a time to talk." />

      <section className={p.section} aria-label="Send an enquiry">
        <div className={p.container}>
          <div className={s.layout}>
            <div className={s.aside}>
              <div className={s.block}>
                <h2 className={p.h3}>What happens next</h2>
                <Ticks items={[
                  'We reply by email to arrange a conversation',
                  'We talk through the problem you want to solve',
                  'We show you Silo, and how it would fit your systems',
                ]} />
              </div>
              <div className={s.block}>
                <h2 className={p.h3}>Founding customer pilots</h2>
                <p className={p.small}>
                  We are welcoming founding customer partners: a focused pilot that connects Silo to a few of your own systems,
                  around one operational problem, with success agreed before we start.
                </p>
              </div>
            </div>
            <div className={s.formCard}><EnquiryForm /></div>
          </div>
        </div>
      </section>
    </main>
  );
}
