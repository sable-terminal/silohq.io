// Silo's architecture in layers, as built: where people work, the intelligence, the connectivity and the customer's
// systems, with governance applied at every layer, and the places Silo can run. Each name is a part of the product.

import type { CSSProperties } from 'react';
import styles from './architecture.diagram.module.css';

const LAYERS = [
  {
    name: 'Where people work',
    parts: [
      { title: 'Ask and work', detail: 'Questions answered with sources, and processes carried out by skills' },
      { title: 'Explore and canvas', detail: 'Objects, links and maps of how they connect' },
      { title: 'Scenarios and approvals', detail: 'What-ifs, and the changes waiting for a decision' },
      { title: 'Apps, API, SDK and MCP', detail: 'Built on the same model and the same permissions' },
    ],
  },
  {
    name: 'Intelligence',
    accent: true,
    parts: [
      { title: 'Organisation model', detail: 'Objects, links and metrics, joined across systems' },
      { title: 'Cross-system reasoning', detail: 'A plan of reads, run against the systems themselves' },
      { title: 'Simulation', detail: 'A dependency graph that people confirm, and scenarios run over it' },
      { title: 'Governed actions', detail: 'Changes as defined actions: approved, receipted, and undone from the receipt where they can be' },
    ],
  },
  {
    name: 'Connectivity',
    parts: [
      { title: 'Protocol engines', detail: 'REST, GraphQL, SOAP, OData, SQL, warehouses, files, email, EDI, HL7' },
      { title: 'Connections as data', detail: 'Each system described by a manifest, not custom code' },
      { title: 'Silo Agent', detail: 'On site, for systems that cannot be reached from outside: OPC UA, MQTT, file shares, SFTP' },
    ],
  },
  {
    name: 'Your systems',
    parts: [
      { title: 'Read in place', detail: 'ERP, CRM, production, finance, documents, warehouses: left where they are' },
      { title: 'Copies only by choice', detail: 'A copy is kept only where you switch one on' },
    ],
  },
] as const;

const GOVERNANCE = [
  'Single sign-on, MFA and SCIM',
  'Permissions as the person asking',
  'Field policies, markings and clearances',
  'Approvals before any change',
  'Receipts and revert',
  'A tamper-evident audit log',
] as const;

const DEPLOYMENT = ['Hosted by Silo in the UK', 'A dedicated environment', 'Your own cloud', 'On your premises'] as const;

export function ArchitectureDiagram() {
  return (
    <figure className={styles.figure}>
      <div className={styles.diagram}>
        <div className={styles.layers}>
          {LAYERS.map((layer) => (
            <section key={layer.name} className={[styles.layer, 'accent' in layer ? styles.accent : ''].join(' ')} aria-label={layer.name}>
              <h3 className={styles.layerName}>{layer.name}</h3>
              <ul className={styles.parts} style={{ '--count': layer.parts.length } as CSSProperties}>
                {layer.parts.map((part) => (
                  <li key={part.title} className={styles.part}>
                    <span className={styles.partTitle}>{part.title}</span>
                    <span className={styles.partDetail}>{part.detail}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        <section className={styles.governance} aria-label="Governance">
          <h3 className={styles.layerName}>Governance, at every layer</h3>
          <ul>{GOVERNANCE.map((g) => <li key={g}>{g}</li>)}</ul>
        </section>
      </div>
      <div className={styles.deployment}>
        <span className={styles.layerName}>Runs</span>
        <ul>{DEPLOYMENT.map((d) => <li key={d}>{d}</li>)}</ul>
      </div>
    </figure>
  );
}
