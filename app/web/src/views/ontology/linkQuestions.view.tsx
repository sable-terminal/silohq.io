'use client';

// Questions about links (C.H.A.O.S stage 12, ENG-649): the links whose values hold but whose meaning only a person can
// give, asked about once for each name a field is written under, one kind of record at a time. "Every value in these
// fields is an employee id; their names are approved_by, raised_by and owner: which are people?" One answer decides
// every field listed under that name, in the answering person's name; the values proved each one already.

import { Fragment } from 'react';
import { Badge } from '../../components/badge.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { FormActions } from '../../components/field.component.tsx';
import { Panel, Section } from '../../components/page.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useConnectionNames } from '../../hooks/connections.hook.ts';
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
  const list = questions.data?.questions ?? [];
  if (list.length === 0) return null;
  const links = list.reduce((n, q) => n + q.names.reduce((m, x) => m + x.links.length, 0), 0);
  const reply = async (q: Question, named: Named, yes: boolean) => {
    const r = await answer.run({ body: {
      target: q.target, name: named.name, answer: yes ? 'yes' : 'no', patternIds: named.links.map((l) => l.patternId),
    } });
    if (!r.ok) return;
    const kind = kindOf(q.target.object);
    const n = r.data.decided;
    say(yes
      ? `${plural(n, 'link')} named ${named.name} confirmed: answers now use ${n === 1 ? 'it' : 'them'} as ${article(kind)} ${kind}`
      : `${plural(n, 'link')} named ${named.name} rejected: answers will not use ${n === 1 ? 'it' : 'them'}`);
  };
  return (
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
            </Panel>
            <DataTable label={`Fields holding ${q.target.object}.${q.target.field}`} rows={q.names} rowKey={(x) => x.name} columns={[
              { id: 'name', header: 'Named', primary: true, cell: (x) => (
                <span>
                  <span className={styles.mono}>{x.name}</span>
                  {x.wantedAt !== null ? <> <Badge tone="warn" title="A question or task needed one of these links and could not use it until this is answered">Needed by a task</Badge></>
                    : x.needed ? <> <Badge tone="info" title="Saved work or a proven route depends on one of these links">In use</Badge></> : null}
                </span>
              ) },
              { id: 'fields', header: 'Fields', width: 'sm', align: 'end', sortValue: (x) => x.links.length, cell: (x) => String(x.links.length) },
              { id: 'where', header: 'In', cell: (x) => <Where named={x} /> },
              { id: 'answer', header: 'Your answer', width: 'lg', cell: (x) => (
                <FormActions>
                  <Button variant="primary" blocked={answer.blocked} pending={answer.pending} onClick={() => reply(q, x, true)}>Yes, {article(kind)} {kind}</Button>
                  <Button blocked={answer.blocked} pending={answer.pending} onClick={() => reply(q, x, false)}>No</Button>
                </FormActions>
              ) },
            ]} />
          </Fragment>
        );
      })}
      {(questions.data?.withheld ?? 0) > 0 ? <p className={styles.muted}>{plural(questions.data!.withheld, 'more link')} wait on someone who may see the systems they join.</p> : null}
    </Section>
  );
}
