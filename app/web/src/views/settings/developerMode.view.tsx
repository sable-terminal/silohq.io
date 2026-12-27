'use client';

// Settings › Developer Mode (ENG-725): what people may do from code and tools in this organisation, for holders of
// developer.manage. Requests per minute and at once, credit budgets, what each kind of credential may be given, how long
// credentials and sign-ins last, and the addresses they may be used from. A change applies on the next request and can
// be undone; each is recorded in the audit log. Silo's own limits hold beside these.

import { useEffect, useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { Checkbox, FormActions, RadioGroup, TextArea, TextField } from '../../components/field.component.tsx';
import { Page, Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { ALL_SCOPES, DEVELOPER_AREAS, orderedScopes, ScopePicker } from '../developer/developer.view.tsx';
import styles from './settings.view.module.css';

type Policy = Output<'readDeveloperPolicy'>['policy'];
type Kind = keyof Policy['scopes'];

const KINDS: readonly { id: Kind; label: string; what: string }[] = [
  { id: 'credential', label: 'Personal credentials', what: 'A client id and secret a person makes for a script or pipeline.' },
  { id: 'application', label: 'Your organisation\'s applications', what: 'Internal tools your developers register, which people sign in to.' },
  { id: 'firstParty', label: 'Silo\'s CLI and MCP bridge', what: 'Silo\'s own tools, signed in to as the person.' },
  { id: 'registered', label: 'Tools that registered themselves', what: 'AI tools speaking MCP, which Silo cannot vouch for.' },
];

/** The form as typed: numbers as text, empty for no limit. */
interface Draft {
  rpmOrganisation: string; rpmPerson: string; rpmCredential: string;
  concurrentPerson: string; concurrentCredential: string;
  budgetPeriod: Policy['budget']['period']; budgetPerson: string; budgetCredential: string;
  simulationsPerson: string; simulationsCredential: string; atLimit: Policy['budget']['atLimit'];
  scopes: Policy['scopes'];
  maxCredentialDays: string; maxGrantDays: string; rotate: boolean; rotationDays: string; jobMinutes: string;
  addresses: string;
}

const text = (n: number | null): string => (n === null ? '' : String(n));

function draftOf(p: Policy): Draft {
  return {
    rpmOrganisation: text(p.requestsPerMinute.organisation), rpmPerson: text(p.requestsPerMinute.person), rpmCredential: text(p.requestsPerMinute.credential),
    concurrentPerson: text(p.concurrent.person), concurrentCredential: text(p.concurrent.credential),
    budgetPeriod: p.budget.period, budgetPerson: text(p.budget.personTokens), budgetCredential: text(p.budget.credentialTokens),
    simulationsPerson: text(p.budget.personSimulations), simulationsCredential: text(p.budget.credentialSimulations), atLimit: p.budget.atLimit,
    scopes: p.scopes,
    maxCredentialDays: String(p.lifetime.maxCredentialDays), maxGrantDays: String(p.lifetime.maxGrantDays),
    rotate: p.lifetime.rotationDays !== null, rotationDays: text(p.lifetime.rotationDays ?? 90), jobMinutes: String(p.lifetime.maxJobMinutes),
    addresses: p.ipAllow.join('\n'),
  };
}

const limit = (value: string): number | null => (value.trim() === '' ? null : Number(value));

/** What a kind may be given, in words. */
function kindSummary(scopes: readonly string[]): string {
  if (scopes.length === 0) return 'Turned off: none may be used';
  if (scopes.length === ALL_SCOPES.length) return 'Anything its person can do';
  const reads = DEVELOPER_AREAS.filter((a) => scopes.includes(`${a.id}:read`)).length;
  const writes = DEVELOPER_AREAS.filter((a) => scopes.includes(`${a.id}:write`)).length;
  if (writes === 0 && reads === DEVELOPER_AREAS.length) return 'Read only, every area';
  return `Reads ${reads} of ${DEVELOPER_AREAS.length} areas, changes ${writes}`;
}

function KindScopes({ kind, value, onClose, onDone }: { kind: typeof KINDS[number]; value: readonly string[]; onClose: () => void; onDone: (next: string[]) => void }) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(value));
  return (
    <Dialog open onClose={onClose} title={`What ${kind.label.toLowerCase()} may be given`} size="lg">
      <div className={styles.form}>
        <p className={styles.muted}>{kind.what} Nothing ticked turns this kind off. Each still does only what its person can do.</p>
        <ScopePicker value={chosen} onChange={setChosen} />
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => onDone(orderedScopes(chosen))}>Use these</Button>
        </FormActions>
      </div>
    </Dialog>
  );
}

function PolicyForm({ policy }: { policy: Policy }) {
  const say = useToast();
  const save = useMutation('updateDeveloperPolicy', { invalidates: ['readDeveloperPolicy'] });
  const [draft, setDraft] = useState<Draft>(() => draftOf(policy));
  const [editing, setEditing] = useState<typeof KINDS[number] | undefined>();
  // Reset only when the saved policy changes (a save, or someone else's), never on a refetch while the admin is typing.
  useEffect(() => { setDraft(draftOf(policy)); }, [policy.version]);
  const set = <K extends keyof Draft>(key: K) => (value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const field = (key: keyof Draft) => ({
    value: draft[key] as string, onChange: (e: { target: { value: string } }) => setDraft((d) => ({ ...d, [key]: e.target.value })),
  });
  const changed = JSON.stringify(draft) !== JSON.stringify(draftOf(policy));

  const submit = async () => {
    const body = {
      requestsPerMinute: { organisation: limit(draft.rpmOrganisation), person: limit(draft.rpmPerson), credential: limit(draft.rpmCredential) },
      concurrent: { person: limit(draft.concurrentPerson), credential: limit(draft.concurrentCredential) },
      budget: {
        period: draft.budgetPeriod, personTokens: limit(draft.budgetPerson), credentialTokens: limit(draft.budgetCredential),
        personSimulations: limit(draft.simulationsPerson), credentialSimulations: limit(draft.simulationsCredential), atLimit: draft.atLimit,
      },
      scopes: draft.scopes as never,
      lifetime: {
        maxCredentialDays: Number(draft.maxCredentialDays), maxGrantDays: Number(draft.maxGrantDays),
        rotationDays: draft.rotate ? Number(draft.rotationDays) : null, maxJobMinutes: Number(draft.jobMinutes),
      },
      ipAllow: draft.addresses.split(/[\n,]/).map((a) => a.trim()).filter((a) => a !== ''),
      version: policy.version,
    };
    const r = await save.run({ body: body as never });
    if (r.ok) say('Saved: it applies from the next request');
  };

  return (
    <form className={styles.stack} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <Section title="Requests per minute" description="Leave a box empty for no limit of your own. Silo's own limits still apply.">
        <div className={styles.fields}>
          <TextField label="Your organisation, together" type="number" min={1} max={1000000} inputMode="numeric" placeholder="No limit" {...field('rpmOrganisation')}
            hint="Every credential and signed-in tool." />
          <TextField label="Each person" type="number" min={1} max={1000000} inputMode="numeric" placeholder="No limit" {...field('rpmPerson')}
            hint="All of one person's credentials and tools." />
          <TextField label="Each credential or tool" type="number" min={1} max={1000000} inputMode="numeric" placeholder="No limit" {...field('rpmCredential')} />
        </div>
      </Section>
      <Section title="Running at once" description="Requests still being answered, and background jobs still to finish, started from code.">
        <div className={styles.fields}>
          <TextField label="Each person" type="number" min={1} max={10000} inputMode="numeric" placeholder="No limit" {...field('concurrentPerson')} />
          <TextField label="Each credential or tool" type="number" min={1} max={10000} inputMode="numeric" placeholder="No limit" {...field('concurrentCredential')} />
        </div>
      </Section>
      <Section title="Credit budgets"
        description="Tokens and simulations used by work done from code, each with its own budget. The people who manage Developer Mode, and the owner of the credential or tool, are told at 80% and at 100%.">
        <div className={styles.form}>
          <RadioGroup name="budget-period" label="Each budget is for" value={draft.budgetPeriod} onChange={set('budgetPeriod')} options={[
            { value: 'period', label: 'A month', hint: 'Your organisation\'s billing month.' },
            { value: 'day', label: 'A day', hint: 'In your organisation\'s time zone.' },
          ]} />
          <div className={styles.fields}>
            <TextField label="Each person, tokens" type="number" min={1} inputMode="numeric" placeholder="No budget" {...field('budgetPerson')} />
            <TextField label="Each credential or tool, tokens" type="number" min={1} inputMode="numeric" placeholder="No budget" {...field('budgetCredential')} />
          </div>
          <div className={styles.fields}>
            <TextField label="Each person, simulations" type="number" min={1} max={1000000} inputMode="numeric" placeholder="No budget" {...field('simulationsPerson')}
              hint="A run counts as one, a re-run as the part of one your plan charges." />
            <TextField label="Each credential or tool, simulations" type="number" min={1} max={1000000} inputMode="numeric" placeholder="No budget" {...field('simulationsCredential')} />
          </div>
          <RadioGroup name="budget-action" label="When a budget is used up" value={draft.atLimit} onChange={set('atLimit')} options={[
            { value: 'alert', label: 'Tell us only', hint: 'Work carries on.' },
            { value: 'refuse', label: 'Stop work done from code', hint: 'Until the budget resets or you raise it. People in Silo are not affected.' },
          ]} />
        </div>
      </Section>
      <Section title="What each kind may be given" description="The most a credential or tool may be allowed. Narrowing it applies at once to those already made.">
        <DataTable label="Kinds of credential" rows={KINDS} rowKey={(k) => k.id} columns={[
          { id: 'kind', header: 'Kind', primary: true, cell: (k) => <span><strong>{k.label}</strong><br /><span className={styles.muted}>{k.what}</span></span> },
          { id: 'may', header: 'May be given', cell: (k) => (draft.scopes[k.id].length === 0
            ? <Badge tone="warn">Turned off</Badge> : kindSummary(draft.scopes[k.id])) },
          { id: 'act', header: <span className="visually-hidden">Change</span>, align: 'end', cell: (k) => (
            <Button size="sm" onClick={() => setEditing(k)}>Change</Button>
          ) },
        ]} />
      </Section>
      <Section title="How long they last" description="Counted from when each was made. Credentials and sign-ins older than this stop until they are replaced.">
        <div className={styles.form}>
          <div className={styles.fields}>
            <TextField label="Longest a credential lasts, days" type="number" min={1} max={365} required inputMode="numeric" {...field('maxCredentialDays')} />
            <TextField label="Longest a sign-in to a tool lasts, days" type="number" min={1} max={365} required inputMode="numeric" {...field('maxGrantDays')} />
          </div>
          <div className={styles.fields}>
            <TextField label="Longest background work from code runs, minutes" type="number" min={5} max={1440} required inputMode="numeric" {...field('jobMinutes')}
              hint="Work asked for from code goes on after its access token ends, while its credential or tool may still be used, up to this long. 360 is six hours." />
          </div>
          <Checkbox label="Require credentials' secrets to be rotated" checked={draft.rotate} onChange={(e) => set('rotate')(e.target.checked)}
            hint="A credential not rotated in time stops until its owner rotates it in Developer, Credentials and tools." />
          {draft.rotate ? (
            <div className={styles.fields}>
              <TextField label="Rotate at least every, days" type="number" min={1} max={365} required inputMode="numeric" {...field('rotationDays')} />
            </div>
          ) : null}
        </div>
      </Section>
      <Section title="Addresses" description="Where credentials and tools may be used from. Leave it empty to allow anywhere.">
        <TextArea label="Allowed addresses" rows={4} {...field('addresses')} placeholder={'203.0.113.0/24\n2001:db8::/32'}
          hint="One per line: an IP address, or a range such as 203.0.113.0/24. A credential can be narrowed further by its owner." />
      </Section>
      {save.error !== undefined ? <ErrorMessage error={save.error} /> : null}
      <FormActions>
        <Button onClick={() => setDraft(draftOf(policy))} disabled={!changed || save.pending}>Undo changes</Button>
        <Button type="submit" variant="primary" pending={save.pending} disabled={!changed}>Save changes</Button>
      </FormActions>
      {editing !== undefined ? (
        <KindScopes kind={editing} value={draft.scopes[editing.id]} onClose={() => setEditing(undefined)}
          onDone={(next) => { setDraft((d) => ({ ...d, scopes: { ...d.scopes, [editing.id]: next } })); setEditing(undefined); }} />
      ) : null}
    </form>
  );
}

export function DeveloperModeSettings() {
  const policy = useQuery('readDeveloperPolicy', {});
  return (
    <Page title="Developer Mode" width="wide"
      description="What people may do from code and tools: how much, how often, from where and for how long. Each change applies from the next request, and is recorded in the audit log."
      meta={policy.data?.policy.updatedAt != null
        ? <span>Last changed by {policy.data.policy.updatedByName ?? 'someone'}, <Time value={policy.data.policy.updatedAt} /></span>
        : <span>Silo's defaults: no limits of your own</span>}>
      <QueryView query={policy} what="Developer Mode's controls">
        {(d) => <PolicyForm policy={d.policy} />}
      </QueryView>
    </Page>
  );
}
