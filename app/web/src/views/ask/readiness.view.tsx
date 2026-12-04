'use client';

// What Ask cannot answer about yet, and how to change that (D374): Ask answers over object
// types, so a system that is connected but read by no type, or still being connected, is out of
// its reach. Each is named with the one thing to do: turn it into object types, or finish
// connecting it. With no type at all, it says so, and where to start.

import Link from 'next/link';
import { Banner } from '../../components/banner.component.tsx';
import { usePermit, useQuery } from '../../data/query.data.ts';
import { useUnseenTypes, useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { connectionHref } from '../../navigation/links.navigation.ts';
import { hrefWith } from '../../utils/href.util.ts';
import styles from './ask.view.module.css';

const SETTING_UP = new Set(['draft', 'probing', 'verified']);

export function AskReadiness() {
  const { data: vocabulary } = useVocabulary();
  const unseen = useUnseenTypes();
  const permit = usePermit('listConnections');
  const connections = useQuery('listConnections', permit.allowed === true ? { query: { limit: 500 } } : null);
  // With nothing in the model, object types waiting in a proposal are the one thing to finish (the UI walkthrough:
  // Gmail's were approved and never applied, and Ask only said to connect a system).
  const proposalsPermit = usePermit('listOntologyProposals');
  // Each next step is offered to whoever may take it; anyone else is told who can (the Ask workspace, 4 Dec).
  const mayConnect = usePermit('createConnection').allowed !== false;
  const mayDerive = usePermit('startOntologyDerivation').allowed !== false;
  const empty = vocabulary !== undefined && vocabulary.objectTypes.length === 0;
  const proposals = useQuery('listOntologyProposals', empty && proposalsPermit.allowed === true ? { query: { status: 'open', limit: 20 } } : null);
  if (vocabulary === undefined) return null;
  const waiting = (proposals.data?.proposals ?? []).find((p) => p.changes.some((c) => c.kind === 'object_type' && c.operation === 'create'));
  const all = connections.data?.connections ?? [];
  if (vocabulary.objectTypes.length === 0 && unseen) {
    return (
      <Banner tone="info" title="Nothing you may ask about yet">
        Your organisation has object types, but each is read from connected systems, and you have access to none of them yet. Ask the owner of a connection to give you access on its Access tab (<Link href="/connect/connections/">Connections</Link>).
      </Banner>
    );
  }
  if (vocabulary.objectTypes.length === 0 && waiting !== undefined) {
    return (
      <Banner tone="info" title="Nothing to ask about yet">
        Object types are waiting in a proposal, <Link href={hrefWith('/ontology/proposals/', { proposal: waiting.id })}>{waiting.title}</Link>.{' '}
        {waiting.status === 'approved' ? 'It is approved: apply it to the model' : 'Approve and apply it'}, and Ask can answer about them.
      </Banner>
    );
  }
  if (vocabulary.objectTypes.length === 0) {
    const anyActive = all.some((c) => c.status === 'active');
    return (
      <Banner tone="info" title="Nothing to ask about yet">
        Ask answers about object types (customers, orders, messages), and there are none yet.{' '}
        {mayConnect ? (
          <><Link href="/connect/connections/?new=1">Connect a system</Link>{anyActive && mayDerive ? <>, or <Link href="/ontology/derive/">turn a connected one into object types</Link></> : ', then turn it into object types'}.</>
        ) : anyActive && mayDerive ? (
          <><Link href="/ontology/derive/">Turn a connected system into object types</Link>, and Ask can answer about it.</>
        ) : 'An administrator of your organisation connects its systems; once they have, Ask can answer about them.'}
      </Banner>
    );
  }
  const read = new Set(vocabulary.objectTypes.flatMap((t) => t.connections));
  const unread = all.filter((c) => c.status === 'active' && !read.has(c.id));
  const settingUp = all.filter((c) => SETTING_UP.has(c.status));
  if (unread.length === 0 && settingUp.length === 0) return null;
  return (
    <Banner tone="info" title="What Ask cannot answer about yet">
      <ul className={styles.readiness}>
        {unread.map((c) => (
          <li key={c.id}>{c.name} is connected, but nothing reads it yet.{' '}
            {mayDerive ? <><Link href={`/ontology/derive/?connection=${c.id}`}>Turn it into object types</Link> and Ask can answer about it.</> : 'Once someone who looks after your organisation model turns it into object types, Ask can answer about it.'}</li>
        ))}
        {settingUp.map((c) => (
          <li key={c.id}>{c.name} is still being connected. <Link href={connectionHref(c.id)}>Finish connecting it</Link>.</li>
        ))}
      </ul>
    </Banner>
  );
}
