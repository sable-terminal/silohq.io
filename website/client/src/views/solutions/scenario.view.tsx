// An industry's featured scenario, the centrepiece of its page: one situation worked through in four stages. Where Silo
// has real screens of the scenario (a synthetic company's data), they are shown as the home page shows them; otherwise
// each stage is drawn as a conceptual view, labelled as one, and never made to look like a product screen.

import { Icon } from '../../components/icon.component.tsx';
import type { Concept, Industry } from '../../content/industries.content.ts';
import { Walkthrough } from '../home/walkthrough.view.tsx';
import act from '../../../public/product/act.png';
import ask from '../../../public/product/ask.png';
import simulate from '../../../public/product/simulate.png';
import understand from '../../../public/product/understand.png';
import sc from './scenario.view.module.css';

const STAGES = ['Investigate', 'Understand', 'Simulate', 'Execute'] as const;

/** What each real screen shows, exactly: the synthetic company Northgate Metals and its orders. */
const SCREENS = [
  { image: ask, story: 'Silo finds the six customer orders at risk if Northgate Metals can’t deliver, read from the ERP.', alt: 'Six sales orders at risk if Northgate Metals can’t deliver, read from the ERP.' },
  { image: understand, story: 'Sales order SO-4821, each property with its source, linked to its customer, part and production run.', alt: 'The page for sales order SO-4821: each property with its source, and links to its customer, part and production run.' },
  { image: simulate, story: 'The scenario reaches 18 parts, orders and production runs, each listed with the path that reached it.', alt: 'The scenario “Northgate Metals can’t deliver”, reaching 18 objects, each with its path.' },
  { image: act, story: 'Moving purchase order PO-1182 to another supplier waits for approval, with before and after, and how it can be undone.', alt: 'An approval to change purchase order PO-1182’s supplier, with before and after and that it can be undone.' },
] as const;

function Artefact({ stage, concept }: { stage: number; concept: Concept }) {
  if (stage === 0) {
    return (
      <div className={sc.artefact}>
        <p className={sc.artefactHead}><Icon name="search" size={13} /> Found, with sources</p>
        <ul className={sc.found}>
          {concept.found.map(([what, system]) => <li key={what}><span>{what}</span><small>{system}</small></li>)}
        </ul>
      </div>
    );
  }
  if (stage === 1) {
    return (
      <div className={sc.artefact}>
        <p className={sc.artefactHead}><Icon name="network" size={13} /> How it connects</p>
        <ol className={sc.chain}>{concept.chain.map((node) => <li key={node}>{node}</li>)}</ol>
      </div>
    );
  }
  if (stage === 2) {
    return (
      <div className={sc.artefact}>
        <p className={sc.artefactHead}><Icon name="branch" size={13} /> Compared, not applied</p>
        <ul className={sc.options}>
          {concept.options.map(([option, effect], i) => (
            <li key={option}><small>Option {String.fromCharCode(65 + i)}</small><strong>{option}</strong><span>{effect}</span></li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className={sc.artefact}>
      <p className={sc.artefactHead}><Icon name="shield" size={13} /> Prepared for approval</p>
      <div className={sc.prepared}>
        <span className={sc.waiting}>Waiting for approval</span>
        <strong>{concept.prepared.deliverable}</strong>
        <span>Approver: {concept.prepared.approver}</span>
      </div>
      <p className={sc.note}>Before and after shown. Nothing is written until it is approved.</p>
    </div>
  );
}

export function FeaturedScenario({ industry }: { industry: Industry }) {
  const { scenario } = industry;
  if (scenario.screens === true) {
    return (
      <section id="scenario" className={sc.light} aria-labelledby="scenario-title">
        <div className={sc.container}>
          <div className={sc.head}>
            <p className={sc.eyebrowDark}>Featured scenario</p>
            <h2 id="scenario-title" className={sc.titleDark}>{scenario.situation}</h2>
            <p className={sc.labelDark}>Real Silo screens · a synthetic company and its data</p>
          </div>
          <Walkthrough steps={STAGES.map((title, i) => ({
            id: title.toLowerCase(), title, text: scenario.stages[i]!, story: SCREENS[i]!.story, image: SCREENS[i]!.image, alt: SCREENS[i]!.alt,
          }))} />
        </div>
      </section>
    );
  }
  const concept = scenario.concept!;
  return (
    <section id="scenario" className={sc.dark} aria-labelledby="scenario-title">
      <div className={sc.container}>
        <div className={sc.head}>
          <p className={sc.eyebrow}>Featured scenario</p>
          <h2 id="scenario-title" className={sc.title}>{scenario.situation}</h2>
          <p className={sc.label}>Illustrative scenario: a conceptual view of how Silo would work through it, not a product screen or a customer deployment.</p>
        </div>
        <ol className={sc.stages}>
          {STAGES.map((stage, i) => (
            <li key={stage} className={sc.stage}>
              <p className={sc.number}>{String(i + 1).padStart(2, '0')}</p>
              <h3 className={sc.stageTitle}>{stage}</h3>
              <p className={sc.stageText}>{scenario.stages[i]}</p>
              <Artefact stage={i} concept={concept} />
            </li>
          ))}
        </ol>
        {scenario.demonstrated !== undefined ? (
          <p className={sc.proof}><span className={sc.proofTag}>Run in Silo</span>{scenario.demonstrated}</p>
        ) : null}
      </div>
    </section>
  );
}
