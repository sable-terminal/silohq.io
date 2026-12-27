'use client';

// Questions about links (C.H.A.O.S stage 12, ENG-649): the links whose values hold but whose meaning only a person can
// give, asked about once for each name a field is written under, one kind of record at a time. "Every value in these
// fields is an employee id; their names are approved_by, raised_by and owner: which are people?" One answer decides
// every field listed under that name, in the answering person's name; the values proved each one already.

import { Fragment, useState } from 'react';
import { Badge } from '../../components/badge.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Checkbox, FormActions } from '../../components/field.component.tsx';
import { Panel, Section } from '../../components/page.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useConnectionNames } from '../../hooks/connections.hook.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { Time } from '../../components/time.component.tsx';
import { plural } from '../../utils/format.util.ts';
import { singularOf } from '../../utils/singular.util.ts';
import styles from './ontology.view.module.css';

type Question = NonNullable<ReturnType<typeof useQuestions>['data']>['questions'][number];
type Named = Question['names'][number];

const useQuestions = () => useQuery('listOntologyRelationshipQuestions', {}, { staleMs: 30_000 });
/** A record kind in words: "cost_centres" is a cost centre. */
const kindOf = (object: string) => singularOf(object.replace(/_/g, ' '));
const article = (words: string) => (/^[aeiou]/i.test(words) ? 'an' : 'a');

/** Where a name's fields are: their systems, the first few named. */
function Where({ named }: { named: Named }) {
  const nameOf = useConnectionNames();
  const systems = [...new Set(named.links.map((l) => nameOf(l.holder.connectionId)))];
  const shown = systems.slice(0, 3).join(', ');
  return <span className={styles.muted}>{systems.length > 3 ? `${shown} and ${systems.length - 3} more` : shown}</span>;
}

/** The links waiting on a person's word about what they mean, a question for each kind of record they hold. */
export function LinkQuestions() {
  const questions = useQuestions();
  const say = useToast();
  const answer = useMutation('answerOntologyRelationshipQuestion', { invalidates: ['listOntologyRelationshipQuestions', 'listOntologyRelationships', 'readOntologyRelationship'] });
  const nameOf = useConnectionNames();
  // D-53: chosen per question, never by default: the answers stand for fields of these names in systems connected later.
  const [standing, setStanding] = useState<ReadonlySet<string>>(new Set());
  const list = questions.data?.questions ?? [];
  const read = questions.data?.read ?? [];
  if (list.length === 0) return <><ReadByAi read={read} /><StandingAnswers /></>;
  const links = list.reduce((n, q) => n + q.names.reduce((m, x) => m + x.links.length, 0), 0);
  const reply = async (q: Question, named: Named, yes: boolean) => {
    const stands = standing.has(keyOf(q));
    // ENG-794: confirming what Silo's AI read, its role goes with the answer, as the person's own.
    const role = yes && named.ai?.names === true ? { meaning: named.ai.role } : {};
    const r = await answer.run({ body: {
      target: q.target, name: named.name, answer: yes ? 'yes' : 'no', patternIds: named.links.map((l) => l.patternId), ...(stands ? { standing: true } : {}), ...role,
    } });
    if (!r.ok) return;
    const kind = kindOf(q.target.object);
    const n = r.data.decided;
    const later = r.data.standingAnswerId !== null ? ` It stands for fields named ${named.name} in systems connected later too.` : '';
    say(yes
      ? `${plural(n, 'link')} named ${named.name} confirmed: answers now use ${n === 1 ? 'it' : 'them'} as ${article(kind)} ${kind}.${later}`
      : `${plural(n, 'link')} named ${named.name} rejected: answers will not use ${n === 1 ? 'it' : 'them'}.${later}`);
  };
  return (
    <>
    <Section title="Questions about links"
      description={`Silo checked these fields against the data: every value is a key of the record named. Their names do not say whether they mean that record, so a person decides. One answer covers every field with that name: ${plural(links, 'link')} in ${plural(list.length, 'question')}. What tasks need comes first; the rest can wait.`}>
      {answer.error !== undefined ? <ErrorMessage error={answer.error} /> : null}
      {list.map((q) => {
        const kind = kindOf(q.target.object);
        const fields = q.names.reduce((n, x) => n + x.links.length, 0);
        return (
          <Fragment key={`${q.target.connectionId}|${q.target.object}|${q.target.field}`}>
            <Panel>
              <p>
                <strong>Are these {kind}s?</strong> {plural(fields, 'field')} hold {q.target.object}.{q.target.field} from {nameOf(q.target.connectionId)} in every value Silo checked.
                {' '}Answer for each name: Yes if a field with that name means {article(kind)} {kind}, No if its values only look like one.
              </p>
              <Checkbox label="Let my answers here stand for systems connected later"
                checked={standing.has(keyOf(q))}
                onChange={() => setStanding((was) => { const next = new Set(was); if (next.has(keyOf(q))) next.delete(keyOf(q)); else next.add(keyOf(q)); return next; })}
                hint={`Silo then answers the same way, in your name, for fields with these names holding ${q.target.object}.${q.target.field} in systems connected later, while you may still confirm the model. You are told each time, can undo each one, and can withdraw it below.`} />
            </Panel>
            <DataTable label={`Fields holding ${q.target.object}.${q.target.field}`} rows={q.names} rowKey={(x) => x.name} columns={[
              { id: 'name', header: 'Named', primary: true, cell: (x) => (
                <span>
                  <span className={styles.mono}>{x.name}</span>
                  {x.wantedAt !== null ? <> <Badge tone="warn" title="A question or task needed one of these links and could not use it until this is answered">Needed by a task</Badge></>
                    : x.needed ? <> <Badge tone="info" title="Saved work or a proven route depends on one of these links">In use</Badge></> : null}
                  {/* ENG-788: where Silo's AI read the name as something else, it says why; the answer is still a person's. */}
                  {x.behaviour?.verdict === 'contradicts' ? <span className={styles.muted}><br />Its records suggest not: {x.behaviour.words}.</span>
                    // ENG-794: a reading Silo's AI is sure of, which nothing in the records could check, waits ready to confirm.
                    : x.ai === undefined ? null : <span className={styles.muted}><br />{!x.ai.names ? 'Silo\'s AI thinks not'
                      : x.ai.sure ? `Silo's AI reads it as the ${x.ai.role}; nothing in the records can check that, so it waits for your word`
                        : `Silo's AI thinks it may be the ${x.ai.role}, but is not sure`}: {x.ai.reasons}</span>}
                </span>
              ) },
              { id: 'fields', header: 'Fields', width: 'sm', align: 'end', sortValue: (x) => x.links.length, cell: (x) => String(x.links.length) },
              { id: 'where', header: 'In', cell: (x) => <Where named={x} /> },
              { id: 'answer', header: 'Your answer', width: 'lg', cell: (x) => (
                <FormActions>
                  <Button variant="primary" blocked={answer.blocked} pending={answer.pending} onClick={() => reply(q, x, true)}>{x.ai?.names === true ? `Yes, the ${x.ai.role}` : `Yes, ${article(kind)} ${kind}`}</Button>
                  <Button blocked={answer.blocked} pending={answer.pending} onClick={() => reply(q, x, false)}>No</Button>
                </FormActions>
              ) },
            ]} />
          </Fragment>
        );
      })}
      {(questions.data?.withheld ?? 0) > 0 ? <p className={styles.muted}>{plural(questions.data!.withheld, 'more link')} wait on someone who may see the systems they join.</p> : null}
    </Section>
    <ReadByAi read={read} />
    <StandingAnswers />
    </>
  );
}

const keyOf = (q: Question) => `${q.target.connectionId}|${q.target.object}|${q.target.field}`;

/**
 * ENG-788: the names Silo's AI read as holding the record their values match, which answers use now. Never fixed fact:
 * Right makes it a person's word; Wrong stops every field of the name being used at once, and can be undone on each link.
 */
function ReadByAi({ read }: { read: readonly Question[] }) {
  const answer = useMutation('answerOntologyRelationshipQuestion', { invalidates: ['listOntologyRelationshipQuestions', 'listOntologyRelationships', 'readOntologyRelationship'] });
  const nameOf = useConnectionNames();
  const say = useToast();
  if (read.length === 0) return null;
  const links = read.reduce((n, q) => n + q.names.reduce((m, x) => m + x.links.length, 0), 0);
  const reply = async (q: Question, named: Named, right: boolean) => {
    const r = await answer.run({ body: {
      target: q.target, name: named.name, answer: right ? 'yes' : 'no', patternIds: named.links.map((l) => l.patternId),
      ...(right && named.basis === 'ai' && named.ai !== undefined ? { meaning: named.ai.role } : {}),
    } });
    if (!r.ok) return;
    const n = r.data.decided;
    say(right ? `${plural(n, 'link')} named ${named.name} confirmed in your name.`
      : `${plural(n, 'link')} named ${named.name} rejected: answers stop using ${n === 1 ? 'it' : 'them'} now. You can undo this on each link.`);
  };
  return (
    <Section title="Settled by Silo"
      description={`Every value in these fields is a key of the record named, and Silo settled what they mean without anyone's word, from their names, how their records behave, or its AI's reading their records could check, so answers use them now: ${plural(links, 'link')}. Those nothing in the records could check come first. If one is wrong, say so and answers stop using it at once.`}>
      {answer.error !== undefined ? <ErrorMessage error={answer.error} /> : null}
      {read.map((q) => {
        const kind = kindOf(q.target.object);
        // ENG-796: those nothing in the records could check first: a person's look matters most there.
        const rows = [...q.names].sort((a, b) => Number(a.checked === true) - Number(b.checked === true));
        return (
          <DataTable key={keyOf(q)} label={`Fields holding ${q.target.object}.${q.target.field} from ${nameOf(q.target.connectionId)}`} rows={rows} rowKey={(x) => x.name} columns={[
            { id: 'name', header: 'Named', primary: true, cell: (x) => <span className={styles.mono}>{x.name}</span> },
            { id: 'read', header: 'Silo reads it as', cell: (x) => (
              <span>{x.basis === 'ai' && x.ai !== undefined ? `the ${x.ai.role}, ${article(kind)} ${kind}` : `${article(kind)} ${kind}`}
                <span className={styles.muted}><br />{x.basis === 'behaviour' && x.behaviour !== undefined ? `Its records show it: ${x.behaviour.words}.`
                  : x.basis === 'ai' && x.ai !== undefined ? `Silo's AI, and its records did not say otherwise: ${x.ai.reasons}`
                    // ENG-796: settled by its name; where nothing in the records could check that, a person's look matters most.
                    : x.checked === true ? 'Its name says so, and its records did not say otherwise.' : 'Its name says so; nothing in its records could check that.'}</span></span>
            ) },
            { id: 'fields', header: 'Fields', width: 'sm', align: 'end', sortValue: (x) => x.links.length, cell: (x) => String(x.links.length) },
            { id: 'where', header: 'In', cell: (x) => <Where named={x} /> },
            { id: 'answer', header: 'Is it right?', width: 'lg', cell: (x) => (
              <FormActions>
                <Button blocked={answer.blocked} pending={answer.pending} onClick={() => reply(q, x, true)}>Right</Button>
                <Button variant="danger" blocked={answer.blocked} pending={answer.pending} onClick={() => reply(q, x, false)}>Wrong</Button>
              </FormActions>
            ) },
          ]} />
        );
      })}
    </Section>
  );
}

/**
 * D-53: the answers people let stand for systems connected later (standing decisions, invariant 9): what each says, who
 * made it, how often Silo has used it, and a way to withdraw it. What it decided stays, each undoable on its link.
 */
function StandingAnswers() {
  const standing = useQuery('listOntologyStandingAnswers', {}, { staleMs: 30_000 });
  const withdraw = useMutation('withdrawOntologyStandingAnswer', { invalidates: ['listOntologyStandingAnswers'] });
  const people = useDirectory();
  const nameOf = useConnectionNames();
  const say = useToast();
  const answers = standing.data?.answers ?? [];
  if (answers.length === 0) return null;
  return (
    <Section title="Answers that stand for systems connected later"
      description="Silo answers these questions the same way when a system connected later has a field with the same name holding the same key, in the name of whoever let the answer stand. Withdraw one and later systems are asked again; what it already decided stays, and each can be undone on its link.">
      {withdraw.error !== undefined ? <ErrorMessage error={withdraw.error} /> : null}
      <DataTable label="Standing answers" rows={answers} rowKey={(a) => a.id} columns={[
        { id: 'name', header: 'Named', primary: true, cell: (a) => <span className={styles.mono}>{a.name}</span> },
        { id: 'answer', header: 'Answer', cell: (a) => (a.answer === 'yes' ? `Yes, ${article(kindOf(a.target.object))} ${kindOf(a.target.object)}${a.meaning === null ? '' : ` (${a.meaning})`}` : `No, not ${article(kindOf(a.target.object))} ${kindOf(a.target.object)}`) },
        { id: 'key', header: 'Holding', cell: (a) => `${a.target.object}.${a.target.field} in ${nameOf(a.target.connectionId)}` },
        { id: 'by', header: 'Let stand by', cell: (a) => <span>{people.nameOf(a.decidedBy)}, <Time value={a.decidedAt} /></span> },
        { id: 'uses', header: 'Used for', width: 'sm', align: 'end', sortValue: (a) => a.uses, cell: (a) => (a.uses === 0 ? 'Not yet' : plural(a.uses, 'field')) },
        { id: 'withdraw', header: <span className="visually-hidden">Withdraw</span>, align: 'end', cell: (a) => (
          <Button size="sm" blocked={withdraw.blocked} pending={withdraw.pending} onClick={async () => {
            const r = await withdraw.run({ params: { answerId: a.id } });
            if (r.ok) say(`The answer for ${a.name} no longer stands: systems connected later will be asked`);
          }}>Withdraw</Button>
        ) },
      ]} />
    </Section>
  );
}
