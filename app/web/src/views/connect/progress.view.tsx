'use client';

// ENG-751 (Tommy, 25 Dec 2026: "one consistent flow through setup to connecting a system automatically applying chaos
// with no additional setup needed for it"). A live connection's page says, as one list, how far Silo has got with it
// on its own: connected; modelled (its tables made object types, which Silo starts the moment it goes live, as whoever
// activated it); linked to the organisation's other systems by C.H.A.O.S (links found from the values, tested against
// the data, proven, or waiting on one question for a person); and ready to ask about. Nothing here needs a click unless
// Silo could not do a step itself, and then the step says why and gives the one action.

import Link from 'next/link';
import type { Output } from '../../api/client.api.ts';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { Checklist, type ChecklistStep } from '../../components/checklist.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useHeldPermissions, usePermit, useQuery } from '../../data/query.data.ts';
import { useRefreshWhile } from '../../hooks/refresh.hook.ts';
import { isActive } from '../../shell/jobs.shell.tsx';
import { typeHref } from '../../navigation/links.navigation.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { plural } from '../../utils/format.util.ts';
import { useMakeTypes } from './makeTypes.view.ts';
import { useWhoMayUseStep } from './whoMayUse.view.tsx';
import type { Connection } from './words.view.ts';

type Pattern = Output<'listOntologyRelationships'>['patterns'][number];

/** Where Silo stands with a connection's links, from the map as the reader may see it. */
export function linkCounts(patterns: readonly Pattern[]) {
  const live = patterns.filter((p) => p.state !== 'rejected');
  const proven = live.filter((p) => !p.stale && (p.state === 'confirmed' || (p.state === 'validated' && p.meaning.established)));
  const asking = live.filter((p) => !p.stale && p.state === 'validated' && !p.meaning.established);
  const testing = live.filter((p) => p.stale || p.state === 'inferred');
  const candidates = live.filter((p) => !p.stale && p.state === 'discovered');
  return { found: live.length, proven: proven.length, asking: asking.length, testing: testing.length, candidates: candidates.length, setAside: patterns.length - live.length };
}

export function ConnectionProgress({ connection, typed, untyped, types }: {
  connection: Connection;
  /** Its tables made object types, by type. */
  types: readonly { id: string; name: string }[];
  typed: boolean;
  untyped: number;
}) {
  const make = useMakeTypes(connection.id, connection.name);
  const canModel = usePermit('startDeriveAndApplyOntology').allowed;
  const { superAdmins } = useHeldPermissions();
  const who = useWhoMayUseStep(connection);
  const map = useQuery('listOntologyRelationships', typed ? { query: { connectionId: connection.id, limit: 500 } } : null, { staleMs: 15_000 });
  const counts = linkCounts(map.data?.patterns ?? []);
  const modelling = make.job !== undefined && isActive(make.job);
  // While Silo is still modelling it or testing its links, the list reads itself again.
  useRefreshWhile(typed && (counts.testing > 0 || modelling), map.refetch, 5000);

  const steps: ChecklistStep[] = [];
  steps.push({
    id: 'connected', title: 'Connected', state: 'done',
    detail: connection.lastHealthyAt === null ? 'Live: people can query it.' : <>Live, last checked <Time value={connection.lastHealthyAt} />.</>,
  });

  // ENG-775: who should use it, asked once it is connected.
  if (who !== undefined) steps.push(who);

  // Modelled: Silo starts it on its own when the system goes live; a step it could not take says why.
  const failed = make.job !== undefined && !isActive(make.job) && (make.job.status === 'failed' || make.job.status === 'interrupted');
  if (typed && untyped === 0) {
    steps.push({
      id: 'modelled', title: 'Modelled', state: 'done',
      detail: <>Its tables are object types people can find and ask about: {types.slice(0, 4).map((t, i) => <span key={t.id}>{i > 0 ? ', ' : ''}<Link href={typeHref(t.id) as never}>{t.name}</Link></span>)}{types.length > 4 ? ` and ${types.length - 4} more` : ''}.</>,
    });
  } else if (modelling) {
    steps.push({ id: 'modelled', title: 'Modelling it', state: 'running', detail: 'Silo is reading its tables and making them object types, with the fields, keys and dates it finds. This takes a minute or so.' });
  } else if (make.waiting !== undefined) {
    steps.push({
      id: 'modelled', title: 'Modelled', state: 'waiting',
      detail: <>Silo drafted its object types, and someone who may change the model approves them: <Link href={hrefWith('/ontology/proposals/', { proposal: make.waiting })}>open the draft</Link>.</>,
    });
  } else {
    steps.push({
      id: 'modelled', title: 'Modelled', state: failed ? 'failed' : 'todo',
      detail: failed ? `Silo could not make its object types: ${make.job?.failureMessage ?? 'something went wrong'}. Try again.`
        : typed ? `${plural(untyped, 'table')} it reads ${untyped === 1 ? 'is' : 'are'} not object types yet.`
          : canModel === false ? `Its object types are made by someone who may change the model: an Admin${superAdmins.length > 0 ? ` or ${superAdmins.slice(0, 2).join(' or ')}` : ''}. Ask one of them to open this page and choose Model it now.`
            : 'Silo makes a system\'s object types on its own when it goes live; it has not yet for this one.',
      action: canModel === false ? undefined : <Button variant="primary" pending={make.pending} blocked={make.blocked} onClick={() => void make.run()}>{failed ? 'Try again' : 'Model it now'}</Button>,
      body: make.error !== undefined ? <ErrorMessage error={make.error} /> : undefined,
    });
  }

  // Linked (C.H.A.O.S): found from the values, tested against the data before anything is used as fact.
  if (!typed) {
    steps.push({ id: 'linked', title: 'Linked to your other systems', state: 'waiting', detail: 'Once it is modelled, Silo finds how its records link to your other systems, from the values, and tests each link against the data.' });
  } else if (map.data === undefined) {
    steps.push({ id: 'linked', title: 'Linked to your other systems', state: map.status === 'error' ? 'failed' : 'running', detail: map.status === 'error' ? 'The links could not be read just now.' : 'Reading what Silo has found…' });
  } else if (counts.found === 0) {
    steps.push({
      id: 'linked', title: 'Linked to your other systems', state: 'done',
      detail: 'No field in it holds another system\'s keys, or another system\'s its, as far as the values show. Silo looks again whenever a system is connected or changes.',
    });
  } else {
    const parts = [
      `${plural(counts.proven, 'link')} proven against the data`,
      counts.testing > 0 ? `${counts.testing} being tested` : null,
      counts.asking > 0 ? `${counts.asking} waiting on a question` : null,
      counts.candidates > 0 ? `${counts.candidates} too uncertain to test yet` : null,
    ].filter((x): x is string => x !== null);
    steps.push({
      id: 'linked', title: 'Linked to your other systems', state: counts.testing > 0 ? 'running' : 'done',
      detail: <>Silo found {plural(counts.found, 'link')} between {connection.name} and your systems: {parts.join(', ')}. A link is used in answers only once proven.{counts.setAside > 0 ? ` ${counts.setAside} did not hold and ${counts.setAside === 1 ? 'is' : 'are'} set aside.` : ''}</>,
      action: <LinkButton href="/ontology/understanding/">{counts.asking > 0 ? 'Answer the questions' : 'See the links'}</LinkButton>,
    });
  }

  steps.push({
    id: 'ready', title: 'Ready to ask about', state: typed && untyped === 0 ? 'done' : 'waiting',
    detail: typed && untyped === 0
      ? (who?.state === 'todo' ? `You may ask about ${connection.name} now; others may once you say who uses it, above.` : `Ask about ${connection.name} on its own or with your other systems.`)
      : 'People can ask about it once it is modelled.',
    action: typed && untyped === 0 ? <LinkButton variant="primary" href="/ask/">Ask about it</LinkButton> : undefined,
  });

  return (
    <Section title="From connected to understood" description="What Silo has done with it on its own since it went live, and the one thing, if any, that waits on someone.">
      <Checklist label={`How far Silo has got with ${connection.name}`} steps={steps} />
    </Section>
  );
}
