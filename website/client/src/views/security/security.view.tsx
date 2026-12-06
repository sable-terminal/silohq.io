// Security: how Silo keeps control, in four parts, and where things stand. Everything here is built into Silo and
// tested by us; nothing is independently certified yet, and the page says so.

import { Closing } from '../shared/closing.view.tsx';
import { PageHead, Ticks } from '../shared/pageParts.view.tsx';
import p from '../shared/page.view.module.css';

const PARTS = [
  {
    id: 'architecture',
    title: 'Architecture',
    lead: 'Where Silo runs, and what it holds.',
    points: [
      'Hosted by Silo in the UK (London), in an environment dedicated to you, in your own cloud, or on your premises',
      'Your data is read where it lives; Silo keeps a copy only where you switch one on',
      'Systems inside your network connect through the Silo Agent, which runs on your side',
      'Credentials for your systems are encrypted, each with its own key; only their last four characters are ever shown',
    ],
  },
  {
    id: 'governance',
    title: 'Governance',
    lead: 'Nothing changes without the right people agreeing.',
    points: [
      'Changes run only as defined actions, routed to the approvers your policy names',
      'Approvers see each record before and after, and approve exactly what they read',
      'A connection may write only after passing a write test: a write, a check and an undo',
      'Each change leaves a receipt, and can be reverted from it where the system allows',
      'Who asked, who approved and what changed are kept in a tamper-evident audit log',
    ],
  },
  {
    id: 'data',
    title: 'Data handling',
    lead: 'What Silo reads, and what it does with it.',
    points: [
      'Answers are read from your systems as the person asking, with bounded results',
      'Every figure says which system it came from and when it was read',
      'The language model plans the reads; it never runs a query or writes data itself',
      'Record text is shared with the language model to answer questions; this can be switched off for any connection',
      'The language model can be a hosted one or one run in your own environment',
    ],
  },
  {
    id: 'access',
    title: 'Access controls',
    lead: 'Everyone sees what they are allowed to, and no more.',
    points: [
      'Sign-in with passwords and multi-factor authentication, or single sign-on through OIDC (such as Microsoft Entra ID and Google) and SAML',
      'People and groups kept in step with your directory through SCIM',
      'Roles and scopes decide what each person may see and do',
      'Field policies, markings and clearances restrict sensitive information, alongside each system’s own permissions',
    ],
  },
] as const;

export function Security() {
  return (
    <main id="main">
      <PageHead eyebrow="Security" title={<>Your information. Your permissions. <span className={p.accent}>Your control.</span></>}
        lead="Silo is designed around controlled access, traceable information and accountable execution. This page sets out how, and where things stand." />

      <section className={p.section} aria-labelledby="status-title">
        <div className={p.container}>
          <div className={p.status}>
            <p><strong id="status-title">Where things stand.</strong> Everything on this page is built into Silo and tested by us. Silo has not yet been independently audited or certified, and we claim no certification we do not hold. We will take your security team through the architecture and answer your questionnaires as part of any evaluation.</p>
          </div>
        </div>
      </section>

      {PARTS.map((part, index) => (
        <section key={part.id} id={part.id} className={[p.section, index % 2 === 0 ? p.tinted : ''].join(' ')} aria-labelledby={`${part.id}-title`}>
          <div className={p.container}>
            <div className={p.split}>
              <div className={p.splitText}>
                <p className={p.eyebrow}>{part.title}</p>
                <h2 id={`${part.id}-title`} className={p.h2}>{part.lead}</h2>
              </div>
              <Ticks items={part.points} />
            </div>
          </div>
        </section>
      ))}

      <Closing />
    </main>
  );
}
