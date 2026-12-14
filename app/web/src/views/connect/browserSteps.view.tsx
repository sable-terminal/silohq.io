'use client';

// D327: a browser connection's steps on its page, in plain words: how its Silo Agent signs in to
// the system's own web pages, and for each object the pages and table its records are read from,
// a record's own page, and the forms its writes fill. The steps hold no login: a step that types
// it says so. To change them: the connector, in Connector code (for developers).

import Link from 'next/link';
import type { Output } from '../../api/client.api.ts';
import { Section } from '../../components/page.component.tsx';
import { EmptyNote } from '../../components/states.component.tsx';
import { hrefWith } from '../../utils/href.util.ts';
import styles from './connect.view.module.css';

type Steps = NonNullable<Output<'getConnectorSetup'>['browser']>;
type Step = Steps['signIn'][number];

const OPERATION: Record<string, string> = { create: 'Making a record', update: 'Changing a record', updateFull: 'Replacing a record', delete: 'Removing a record', upsert: 'Making or changing a record' };

const PLACEHOLDER = /\{(params|values|identifier|filter|sort)(?:\.([A-Za-z_][A-Za-z0-9_]{0,62})(?:\.([a-z_]{2,12}))?)?\}/g;
const FILTER: Record<string, (field: string) => string> = {
  eq: (f) => `the ${f} asked for`, ne: (f) => `the ${f} to leave out`,
  lt: (f) => `the ${f} the records should be below`, lte: (f) => `the highest ${f} asked for`,
  gt: (f) => `the ${f} the records should be above`, gte: (f) => `the lowest ${f} asked for`,
  contains: (f) => `the text ${f} should contain`, starts_with: (f) => `the text ${f} should start with`,
};

/** What a placeholder is filled in with, in plain words. */
function sayPlaceholder(scope: string, name: string | undefined, op: string | undefined): string {
  switch (scope) {
    case 'params': return `the ${name ?? ''} setting`;
    case 'values': return `the record's ${name ?? ''}`;
    case 'identifier': return "the record's identifier";
    case 'filter': return FILTER[op ?? '']?.(name ?? '') ?? `the ${name ?? ''} asked for`;
    default: return `the order by ${name ?? ''}`;
  }
}

/** A step's text with what each of its placeholders is filled in with, if it has any. */
function filled(text: string): string {
  const said = [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => sayPlaceholder(m[1] ?? '', m[2], m[3])))];
  return said.length === 0 ? '' : `, filling in ${said.length === 1 ? said[0] : `${said.slice(0, -1).join(', ')} and ${said[said.length - 1]}`}`;
}

/** A value a step types or chooses: what fills it in, when it is one placeholder; else the value quoted. */
function sayValue(value: string): { said: string; filling: string } {
  const whole = new RegExp(`^${PLACEHOLDER.source}$`).exec(value);
  return whole !== null ? { said: sayPlaceholder(whole[1] ?? '', whole[2], whole[3]), filling: '' } : { said: `"${value}"`, filling: filled(value) };
}

/** A step as a person reads it. */
export function sayStep(step: Step): string {
  const inFrame = 'frame' in step && step.frame !== undefined ? ` in the frame ${Array.isArray(step.frame) ? step.frame.join(' › ') : step.frame}` : '';
  const where = ('selector' in step && step.selector !== undefined ? step.text !== undefined ? `"${step.text}" (${step.selector})` : step.selector : '') + inFrame;
  switch (step.do) {
    case 'goto': return `Open ${step.url}${filled(step.url)}`;
    case 'fill': {
      if (step.login !== undefined) return `Type the login's ${step.login === 'username' ? 'user name' : step.login === 'otp' ? 'one-time code' : 'password'} into ${where}`;
      const v = sayValue(step.value ?? '');
      return `Type ${v.said} into ${where}${v.filling}`;
    }
    case 'click': return `Click ${where}`;
    case 'select': { const v = sayValue(step.label ?? step.value ?? ''); return `Choose ${v.said} in ${where}${v.filling}`; }
    case 'check': return `${step.checked === true ? 'Tick' : step.checked === false ? 'Clear' : `Set (${String(step.checked)})`} ${where}`;
    case 'press': return `Press ${step.key}`;
    case 'wait': return step.gone === true ? `Wait until ${where || `"${step.text ?? ''}"`} has gone` : `Wait for ${where || `"${step.text ?? ''}"`}`;
    case 'expect': return `Check the page shows ${where || `"${step.text ?? ''}"`}`;
    case 'dialog': return step.answer === 'accept' ? 'Accept the questions the page asks after this' : 'Dismiss the questions the page asks after this';
    case 'table': return `Read the records in the table ${where}: ${Object.entries(step.columns).map(([f, c]) => `${f} from "${c.column}"`).join(', ')}${step.next !== undefined ? `, page after page (${step.next.selector})` : ''}`;
    case 'list': return `Read a record from each ${where}: ${Object.keys(step.fields).join(', ')}${step.next !== undefined ? `, page after page (${step.next.selector})` : ''}`;
    case 'read': return `Read ${step.field} from ${where}`;
    case 'window': return step.which === 'newest' ? 'Go to the window the page opened' : 'Go back to the first window';
    case 'upload': return `Put the file ${step.name} in ${where}`;
    case 'download': return `Download the ${step.format === 'csv' ? 'CSV' : 'JSON Lines'} file ${where} gives, and read its records`;
  }
}

function List({ steps }: { steps: readonly Step[] }) {
  if (steps.length === 0) return <EmptyNote>None.</EmptyNote>;
  return <ol className={styles.recordedSteps}>{steps.map((s, i) => <li key={i}><span>{sayStep(s)}</span></li>)}</ol>;
}

export function BrowserStepsTab({ steps, connectorId, ownConnector }: { steps: Steps; connectorId: string; ownConnector: boolean }) {
  return (
    <>
      <Section title="Signing in" description="Run by your Silo Agent in its host's browser before every read and write. The login is typed from where it is kept sealed; it is never in these steps.">
        <List steps={steps.signIn} />
      </Section>
      {steps.objects.map((o) => (
        <Section key={o.name} title={o.name} description="Reads send nothing back to the system after signing in; writes run only once approved, and each checks the system's confirmation.">
          <h3 className={styles.subheading}>Reading its records</h3>
          <List steps={o.steps} />
          {o.record !== null ? (<><h3 className={styles.subheading}>Reading one record</h3><List steps={o.record} /></>) : null}
          {o.writes.map((w) => (<div key={w.operation}><h3 className={styles.subheading}>{OPERATION[w.operation] ?? w.operation}</h3><List steps={w.steps} /></div>))}
        </Section>
      ))}
      <p className={styles.muted}>
        {ownConnector ? <>To change these steps, <Link href={hrefWith('/connect/builder/', { edit: connectorId }) as never}>edit the connector</Link> (for developers): a new recording can replace them.</>
          : 'These steps are the connector\'s; its publisher changes them.'}
      </p>
    </>
  );
}
