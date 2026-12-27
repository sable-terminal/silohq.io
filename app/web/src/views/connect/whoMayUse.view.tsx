'use client';

// ENG-775 (Tommy, 27 Dec 2026: "Ask at connect"): who should use a system, asked as soon as it is connected. Just the team
// it belongs to, everyone in the organisation, or chosen teams. What the person may grant themselves (their own team, the
// teams beneath an admin) is given at once; the rest goes to the organisation's super admins, who give it with one click,
// and the person is told. Nothing is widened behind anyone's back: the delegation rules stay as they are.

import { useState } from 'react';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { Checkbox, RadioGroup } from '../../components/field.component.tsx';
import type { ChecklistStep } from '../../components/checklist.component.tsx';
import { ErrorMessage, explain } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { isApiError } from '../../api/client.api.ts';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { useWorkspace } from '../../shell/context.shell.tsx';
import type { Connection } from './words.view.ts';

type Choice = 'team' | 'everyone' | 'teams';

function either(names: readonly string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The step: done once anyone beyond its owner may use it, or a super admin has it to decide; else the question. */
export function useWhoMayUseStep(connection: Connection): ChecklistStep | undefined {
  const people = useDirectory();
  const grants = useQuery('listConnectionGrants', { query: { connectionId: connection.id } }, { staleMs: 15_000 });
  const asked = useQuery('listConnectionAccessRequests', { query: { connectionId: connection.id, mine: 'true' } }, { staleMs: 15_000 });
  // Someone who may not see its grants is not who decides who uses it.
  if (grants.status === 'error' || grants.data === undefined) return undefined;
  const live = grants.data.grants.filter((g) => g.revokedAt === null);
  const teams = live.filter((g) => g.granteeScopeId !== null).map((g) => people.scopeName(g.granteeScopeId));
  const everyone = live.some((g) => g.granteeRoleId !== null);
  const persons = live.filter((g) => g.granteeMembershipId !== null).length;
  const waiting = (asked.data?.requests ?? []).filter((r) => r.decidedAt === null);
  const waitingFor = waiting.map((r) => (r.wholeOrganisation ? 'everyone' : people.scopeName(r.granteeScopeId)));
  const given = everyone ? 'everyone in the organisation' : [...teams, ...(persons > 0 ? [`${persons} ${persons === 1 ? 'person' : 'people'}`] : [])];
  const manage = <LinkButton href={hrefWith('/connect/connections/', { connection: connection.id, tab: 'access' })}>Change who may use it</LinkButton>;
  if (typeof given === 'string' || given.length > 0 || waiting.length > 0) {
    const parts = [
      typeof given === 'string' ? `Given to ${given}.` : given.length > 0 ? `Given to ${either(given)}.` : null,
      waiting.length > 0 ? `Waiting for a super admin to give it to ${either(waitingFor)}.` : null,
    ].filter((x): x is string => x !== null);
    return { id: 'who', title: 'Who may use it', state: waiting.length > 0 && typeof given !== 'string' && given.length === 0 ? 'running' : 'done', detail: parts.join(' '), action: manage };
  }
  return {
    id: 'who', title: 'Who may use it', state: 'todo',
    detail: 'Only you can use it so far. Say who else should query it; reading is still limited per object and field by your organisation\'s policies.',
    body: <WhoMayUseForm connection={connection} />,
  };
}

function WhoMayUseForm({ connection }: { connection: Connection }) {
  const say = useToast();
  const people = useDirectory();
  const grant = useMutation('grantConnection', { invalidates: ['listConnectionGrants'] });
  const ask = useMutation('requestConnectionAccess', { invalidates: ['listConnectionAccessRequests', 'listConnectionGrants'] });
  const [choice, setChoice] = useState<Choice>('team');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(undefined);
  const home = connection.owningScopeId ?? null;
  const homeName = home === null ? 'its team' : people.scopeName(home);

  // A team the person grants themselves is given at once; one beyond them is asked of a super admin.
  const giveTeam = async (scopeId: string): Promise<'given' | 'asked' | 'failed'> => {
    const direct = await grant.run({ body: { connectionId: connection.id, grantee: { kind: 'scope', id: scopeId }, access: 'read' } });
    if (direct.ok) return 'given';
    if (!(isApiError(direct.error) && direct.error.kind === 'forbidden')) {
      setFailure(grant.error ?? direct.error);
      return 'failed';
    }
    const asked = await ask.run({ body: { connectionId: connection.id, scopeId } });
    if (asked.ok) return asked.data.request.decidedAt !== null ? 'given' : 'asked';
    setFailure(ask.error ?? asked.error);
    return 'failed';
  };

  const submit = async () => {
    setBusy(true);
    setFailure(undefined);
    try {
      if (choice === 'everyone') {
        const asked = await ask.run({ body: { connectionId: connection.id, scopeId: null } });
        if (!asked.ok) {
          setFailure(asked.error);
          return;
        }
        const admins = asked.data.superAdmins;
        say(asked.data.request.decidedAt !== null ? `${connection.name} is given to everyone in the organisation`
          : `Asked ${admins.length > 0 ? either(admins) : 'a super admin'} to give ${connection.name} to everyone. You will be told when they decide.`);
        return;
      }
      const targets = choice === 'team' ? (home === null ? [] : [home]) : [...chosen];
      const outcomes = await Promise.all(targets.map(async (id) => ({ id, outcome: await giveTeam(id) })));
      const given = outcomes.filter((o) => o.outcome === 'given').map((o) => people.scopeName(o.id));
      const asked = outcomes.filter((o) => o.outcome === 'asked').map((o) => people.scopeName(o.id));
      const said = [
        given.length > 0 ? `Given to ${either(given)}.` : null,
        asked.length > 0 ? `Asked a super admin to give it to ${either(asked)}; you will be told when they decide.` : null,
      ].filter((x): x is string => x !== null);
      if (said.length > 0) say(said.join(' '));
    } finally {
      setBusy(false);
    }
  };

  const options: { value: Choice; label: string; hint: string }[] = [
    { value: 'team', label: `Just my team: ${homeName}`, hint: 'Everyone in it, and in the teams beneath it.' },
    { value: 'everyone', label: 'Everyone in the organisation', hint: 'A super admin gives this; Silo asks them for you.' },
    { value: 'teams', label: 'Chosen teams', hint: 'Teams beyond yours are asked of a super admin.' },
  ];
  return (
    <div>
      <RadioGroup name={`who-${connection.id}`} label="Who should use it" value={choice} onChange={setChoice} options={home === null ? options.slice(1) : options} />
      {choice === 'teams' ? (
        <div role="group" aria-label="Teams">
          {people.scopes.map((s) => (
            <Checkbox key={s.id} label={s.name} checked={chosen.has(s.id)} onChange={() => setChosen((c) => {
              const next = new Set(c);
              if (next.has(s.id)) next.delete(s.id); else next.add(s.id);
              return next;
            })} />
          ))}
        </div>
      ) : null}
      <Button variant="primary" pending={busy} disabled={choice === 'teams' && chosen.size === 0} onClick={() => void submit()}>Give access</Button>
      {failure !== undefined ? <ErrorMessage error={failure} /> : null}
    </div>
  );
}

/**
 * ENG-775 (Tommy: "No, one-click self-grant"): no one, a super admin included, reads a connected system until it is given to
 * them. Where Silo says so, a super admin may give themselves every live one at once, to read; anyone else is told whom to ask.
 */
export function GiveYourselfAccess() {
  const say = useToast();
  const { superAdmin, superAdmins } = useSuperAdmin();
  const workspace = useWorkspace();
  const connections = useQuery('listConnections', superAdmin ? { query: { limit: 500 } } : null);
  const grant = useMutation('grantConnection', { invalidates: ['listConnectionGrants'] });
  const [busy, setBusy] = useState(false);
  const me = workspace.session.membershipId;
  if (!superAdmin) {
    return superAdmins.length > 0 ? <p>Ask {either(superAdmins.slice(0, 2)).replace(/ and /, ' or ')} to give you the systems you need.</p> : null;
  }
  const live = (connections.data?.connections ?? []).filter((c) => c.status === 'active');
  if (live.length === 0 || me === undefined) return null;
  return (
    <p>
      As a super admin you may give yourself access.{' '}
      <Button size="sm" variant="primary" pending={busy} onClick={async () => {
        setBusy(true);
        let given = 0;
        for (const c of live) {
          const done = await grant.run({ body: { connectionId: c.id, grantee: { kind: 'membership', id: me }, access: 'read' } });
          if (done.ok) given += 1;
        }
        setBusy(false);
        say(given === live.length ? `You may read all ${live.length} connected systems. Ask again.`
          : `You may read ${given} of ${live.length} connected systems; the rest failed: ${explain(grant.error).detail}`, given === live.length ? undefined : { tone: 'danger' });
      }}>Give myself access to every connected system</Button>
    </p>
  );
}

function useSuperAdmin(): { superAdmin: boolean; superAdmins: readonly string[] } {
  const held = useQuery('readMyPermissions', {}, { staleMs: 5 * 60_000 });
  return { superAdmin: held.data?.superAdmin === true, superAdmins: held.data?.superAdmins ?? [] };
}
