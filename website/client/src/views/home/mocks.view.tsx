// Illustrations of Silo at work, drawn in HTML so they read at any size. Every one is marked illustrative: the names
// and figures are synthetic, never a customer's (the playbook: never present synthetic data as a customer's result).

import type { ReactNode } from 'react';
import m from './mocks.view.module.css';

function Check() {
  return (
    <svg viewBox="0 0 16 16" className={m.icon} aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
  );
}

function Arrow() {
  return (
    <svg viewBox="0 0 16 16" className={m.icon} aria-hidden="true"><path d="M3 8h9.5M9 4.5L12.5 8 9 11.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
  );
}

function Undo() {
  return (
    <svg viewBox="0 0 16 16" className={m.icon} aria-hidden="true"><path d="M5.5 4L2.5 7l3 3M2.8 7h7.2a3.5 3.5 0 010 7H7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
  );
}

function System({ children }: { children: ReactNode }) {
  return <span className={m.system}>{children}</span>;
}

/** The note every illustration carries. */
export function Illustrative({ dark = false }: { dark?: boolean }) {
  return <p className={[m.note, dark ? m.noteDark : ''].join(' ')}>Illustrative example with synthetic data.</p>;
}

function Window({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <div className={[m.window, className ?? ''].join(' ')}>
      <div className={m.chrome} aria-hidden="true">
        <span className={m.lights}><i /><i /><i /></span>
        <span className={m.address}>{title}</span>
      </div>
      {children}
    </div>
  );
}

const ORDERS = [
  ['SO-4821', 'Harbour Engineering', '12 Dec', ['ERP', 'Production']],
  ['SO-4830', 'Kestrel Marine', '15 Dec', ['ERP', 'CRM']],
  ['SO-4844', 'Arden Rail', '19 Dec', ['ERP', 'Production']],
] as const;

/** The hero: a question asked once, answered from three systems, with what comes next floating beside it. */
export function AskMock() {
  return (
    <figure className={m.hero}>
      <Window title="silo · Ask">
        <div className={m.app}>
          <div className={m.rail} aria-hidden="true">
            <span className={m.railLogo} />
            {Array.from({ length: 5 }, (_, i) => <span key={i} className={[m.railItem, i === 1 ? m.railActive : ''].join(' ')} />)}
          </div>
          <div className={m.appMain}>
            <p className={m.kicker}>Ask</p>
            <p className={m.question}>Which customer orders are at risk if Northgate Metals can’t deliver?</p>
            <div className={m.answer}>
              <p className={m.answerLead}><strong>14 open orders</strong> for 6 customers depend on parts from Northgate Metals. <strong>9</strong> are due in the next three weeks.</p>
              <table className={m.table}>
                <thead><tr><th scope="col">Order</th><th scope="col">Customer</th><th scope="col">Due</th><th scope="col">From</th></tr></thead>
                <tbody>
                  {ORDERS.map(([order, customer, due, systems]) => (
                    <tr key={order}>
                      <td className={m.mono}>{order}</td><td>{customer}</td><td className={m.mono}>{due}</td>
                      <td><span className={m.systems}>{systems.map((s) => <System key={s}>{s}</System>)}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className={m.sources}><Check /> Read just now from 3 systems, as you</p>
            </div>
            <div className={m.followUp} aria-hidden="true"><span>Ask a follow-up…</span><span className={m.send}><Arrow /></span></div>
          </div>
        </div>
      </Window>
      <div className={[m.float, m.floatTop].join(' ')} aria-hidden="true">
        <span className={m.floatIcon}><Arrow /></span>
        <span>
          <span className={m.floatTitle}>Simulated: switch to Eastfield Alloys</span>
          <span className={m.floatText}>12 of 14 orders on time</span>
        </span>
      </div>
      <div className={[m.float, m.floatBottom].join(' ')} aria-hidden="true">
        <span className={m.floatTitle}>Awaiting your approval</span>
        <span className={m.floatText}>Re-route 3 purchase orders</span>
        <span className={m.floatButton}>Approve</span>
      </div>
      <figcaption><Illustrative /></figcaption>
    </figure>
  );
}

/** Ask: how an answer was reached, step by step, each from the system that holds it. */
export function PlanMock() {
  const steps = [
    ['Read the open orders', 'ERP'],
    ['Matched each part to its supplier', 'ERP'],
    ['Read the production schedule', 'Production'],
    ['Joined each order to its customer', 'CRM'],
  ] as const;
  return (
    <figure className={m.panel}>
      <p className={m.panelTitle}>How Silo answered</p>
      <ol className={m.steps}>
        {steps.map(([step, system]) => (
          <li key={step} className={m.step}><span className={m.done}><Check /></span><span className={m.stepText}>{step}</span><System>{system}</System></li>
        ))}
      </ol>
      <div className={m.totals}>
        <span><strong>14</strong> orders</span><span><strong>6</strong> customers</span><span><strong>3</strong> systems</span>
      </div>
      <figcaption><Illustrative /></figcaption>
    </figure>
  );
}

/** Understand: the organisation as Silo models it, each link between kinds of thing, each from its system. */
export function ModelMock() {
  const links = [
    ['Supplier', 'ERP', 'supplies', 'Part', 'ERP'],
    ['Part', 'ERP', 'is used in', 'Order', 'ERP'],
    ['Order', 'ERP', 'is placed by', 'Customer', 'CRM'],
    ['Order', 'ERP', 'is made on', 'Production line', 'Production'],
  ] as const;
  return (
    <figure className={m.panel}>
      <p className={m.panelTitle}>Your organisation, as Silo understands it</p>
      <ul className={m.links}>
        {links.map(([from, fromSystem, verb, to, toSystem]) => (
          <li key={`${from}-${to}`} className={m.linkRow}>
            <span className={m.node}><span className={m.nodeName}>{from}</span><System>{fromSystem}</System></span>
            <span className={m.edge}><span className={m.edgeLabel}>{verb}</span></span>
            <span className={m.node}><span className={m.nodeName}>{to}</span><System>{toSystem}</System></span>
          </li>
        ))}
      </ul>
      <p className={m.footnote}><Check /> Every value traceable to the system and record it came from</p>
      <figcaption><Illustrative /></figcaption>
    </figure>
  );
}

/** Simulate: two responses compared before anything changes. */
export function ScenarioMock() {
  const rows = [
    ['Orders on time', '5 of 14', '12 of 14'],
    ['Customers affected', '6', '2'],
    ['Added cost', '—', '£8,400'],
    ['Production changes', 'None', '2 lines re-sequenced'],
  ] as const;
  return (
    <figure className={m.panel}>
      <p className={m.panelTitle}>Two responses, compared</p>
      <div className={m.compare}>
        <div className={m.option}>
          <p className={m.optionName}>Wait for Northgate Metals</p>
          <dl className={m.metrics}>{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        </div>
        <div className={[m.option, m.optionChosen].join(' ')}>
          <p className={m.optionName}>Switch to Eastfield Alloys</p>
          <dl className={m.metrics}>{rows.map(([label, , value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        </div>
      </div>
      <p className={m.footnote}><Check /> Nothing in your systems changes until you choose</p>
      <figcaption><Illustrative /></figcaption>
    </figure>
  );
}

/** Act: a change exactly as it will be written, waiting for the person who approves it. */
export function ApprovalMock() {
  const changes = [['PO-1182'], ['PO-1187'], ['PO-1190']] as const;
  return (
    <figure className={m.panel}>
      <div className={m.approvalHead}>
        <p className={m.panelTitle}>Re-route 3 purchase orders</p>
        <span className={[m.pill, m.pillAmber].join(' ')}>Awaiting approval</span>
      </div>
      <table className={m.table}>
        <thead><tr><th scope="col">Record</th><th scope="col">Field</th><th scope="col">Before</th><th scope="col">After</th></tr></thead>
        <tbody>
          {changes.map(([po]) => (
            <tr key={po}><td className={m.mono}>{po}</td><td>Supplier</td><td className={m.before}>Northgate Metals</td><td className={m.after}>Eastfield Alloys</td></tr>
          ))}
        </tbody>
      </table>
      <div className={m.approvalFoot}>
        <span className={m.approver}>0 of 1 approvals · Operations Director</span>
        <span className={m.fakeButtons} aria-hidden="true"><span className={m.fakeSecondary}>Reject</span><span className={m.fakePrimary}>Approve what you read</span></span>
      </div>
      <figcaption><Illustrative /></figcaption>
    </figure>
  );
}

/** Governance: one change's trail, from proposal to receipt. */
export function TrailMock() {
  const trail = [
    ['Proposed', 'Re-route 3 purchase orders · Sam Patel, Supply chain', 'Proposed', m.pillNeutral],
    ['Approved', 'Exactly what was read · Operations Director', 'Approved', m.pillGreen],
    ['Written to ERP', '3 of 3 records read back the same', 'Verified', m.pillGreen],
    ['Receipt kept', 'Everything it changed, and how to put it back', 'Can be undone', m.pillViolet],
  ] as const;
  return (
    <figure className={[m.panel, m.trailPanel].join(' ')}>
      <ol className={m.trail}>
        {trail.map(([title, text, status, tone], i) => (
          <li key={title} className={m.trailItem}>
            <span className={m.trailDot}>{i === trail.length - 1 ? <Undo /> : <Check />}</span>
            <span className={m.trailBody}><span className={m.trailTitle}>{title}</span><span className={m.trailText}>{text}</span></span>
            <span className={[m.pill, tone].join(' ')}>{status}</span>
          </li>
        ))}
      </ol>
      <figcaption><Illustrative /></figcaption>
    </figure>
  );
}

/** An industry's question, and what Silo looks across to answer it. */
export function QuestionCard({ question, across }: { question: string; across: readonly string[] }) {
  return (
    <figure className={[m.panel, m.questionCard].join(' ')}>
      <p className={m.kicker}>Ask</p>
      <p className={m.bigQuestion}>{question}</p>
      <p className={m.acrossTitle}>Silo looks across</p>
      <ul className={m.across}>
        {across.map((a) => <li key={a}><Check />{a}</li>)}
      </ul>
    </figure>
  );
}
