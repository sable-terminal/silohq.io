'use client';

// The pages a tool sends a person to (ENG-723), outside the workspace, in the sign-in frame:
// - /oauth/authorize/: the consent page. It names the tool (an organisation's application, Silo's own, or one that
//   registered itself, as AI tools speaking MCP do), where the person goes back to, and what it asks to do, which the
//   person may narrow. Allowing sends them back to the tool with a code; not allowing sends them back with access_denied.
//   A request Silo cannot send back safely (an unknown tool, an address it did not register) is explained here instead.
// - /oauth/device/: the code a device showed (the Silo CLI on a server, say), typed here, then the same choice.
// Either one first sends someone not signed in to sign in, and back. Only a holder of the Developer role may allow a tool.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Checkbox, FormActions, TextField } from '../../components/field.component.tsx';
import { useData } from '../../data/query.data.ts';
import { here, signInHref } from '../../utils/href.util.ts';
import { ALL_SCOPES, DEVELOPER_AREAS, orderedScopes } from '../developer/developer.view.tsx';
import accountStyles from '../account/account.view.module.css';
import { EntryFrame } from './frame.view.tsx';
import { useAttempt } from './signIn.view.tsx';
import styles from './frame.view.module.css';

type Asked = Extract<Output<'readOAuthAuthorisation'>, { outcome: 'ask' }>;
type Client = Asked['client'];

const HOME = <Link href="/">Go to Silo</Link>;

/** Signed in with a second factor where one is needed, or off to sign in and back. */
function useSignedIn(): boolean {
  const { api } = useData();
  const router = useRouter();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    void (async () => {
      try {
        const session = await api.call('currentSession', {}, { attempts: 1 });
        if (session.mfa === 'required' || session.mfa === 'enrolment_required') router.replace(signInHref(here(), 'mfa') as never);
        else setReady(true);
      } catch {
        router.replace(signInHref(here()) as never);
      }
    })();
    // Once, when the page opens.
  }, []);
  return ready;
}

/** Who is asking, in words a person can check. */
function WhoAsks({ client }: { client: Client }) {
  if (client.kind === 'first_party') return <p>{client.name} is Silo's own tool.</p>;
  if (client.kind === 'application') {
    return <p>{client.name} is an application {client.ownerName !== null ? <>{client.ownerName} registered </> : null}in your organisation.</p>;
  }
  return (
    <Banner tone="warn" title="This tool registered itself">
      Silo cannot vouch for it. Allow it only if you started this sign-in from {client.name} just now.
    </Banner>
  );
}

/** What the tool may do, chosen by the person: what it asked for, or else reading everything, within what it may have. */
function initialScopes(requested: readonly string[] | null, allowed: readonly string[]): Set<string> {
  if (requested !== null) return new Set(requested);
  const reads = allowed.filter((s) => s.endsWith(':read'));
  return new Set(reads.length > 0 ? reads : allowed);
}

/**
 * What the tool may do, one checkbox a line: what it asked for (or, asking for nothing, reading everything) ticked and
 * shown; everything else it may have behind "Show everything it may have".
 */
function ConsentScopes({ value, onChange, allowed, initial }: {
  value: ReadonlySet<string>; onChange: (next: ReadonlySet<string>) => void; allowed: readonly string[]; initial: ReadonlySet<string>;
}) {
  const [all, setAll] = useState(false);
  const offered = ALL_SCOPES.filter((s) => allowed.includes(s));
  const shown = all ? offered : offered.filter((s) => initial.has(s) || value.has(s));
  const toggle = (scope: string) => {
    const next = new Set(value);
    if (next.has(scope)) next.delete(scope); else next.add(scope);
    onChange(next);
  };
  return (
    <>
      <ul className={accountStyles.scopeList} aria-label="What it may do">
        {shown.map((scope) => {
          const [area, kind] = scope.split(':') as [string, 'read' | 'write'];
          const about = DEVELOPER_AREAS.find((a) => a.id === area)!;
          return (
            <li key={scope}>
              <Checkbox label={`${kind === 'read' ? 'Read' : 'Change'} ${about.label.toLowerCase()}`} hint={about.what}
                checked={value.has(scope)} onChange={() => toggle(scope)} />
            </li>
          );
        })}
      </ul>
      {shown.length < offered.length ? (
        <Button size="sm" variant="ghost" className={accountStyles.more} onClick={() => setAll(true)}>Show everything it may have ({offered.length - shown.length} more)</Button>
      ) : null}
    </>
  );
}

function Choice({ client, requested, allowed, busy, problem, onDecide }: {
  client: Client; requested: readonly string[] | null; allowed: readonly string[]; busy: boolean; problem: string | undefined;
  onDecide: (allow: boolean, scopes: string[]) => void;
}) {
  const [initial] = useState<ReadonlySet<string>>(() => initialScopes(requested, allowed));
  const [scopes, setScopes] = useState<ReadonlySet<string>>(initial);
  return (
    <div className={styles.form}>
      <WhoAsks client={client} />
      {client.returnsTo !== null ? <p>Afterwards you go back to <strong>{client.returnsTo}</strong>.</p> : null}
      <p>It will act as you, never doing more than you can yourself. {requested === null ? 'It did not say what it needs, so it may read what you can see:' : 'It asks to:'}</p>
      <ConsentScopes value={scopes} onChange={setScopes} allowed={allowed} initial={initial} />
      {problem !== undefined ? <Banner tone="danger" title="That did not work">{problem}</Banner> : null}
      <FormActions>
        <Button onClick={() => onDecide(false, [])} disabled={busy}>Don't allow</Button>
        <Button variant="primary" pending={busy} disabled={scopes.size === 0} onClick={() => onDecide(true, orderedScopes(scopes))}>Allow</Button>
      </FormActions>
      <p className={accountStyles.note}>You can sign it out at any time from Developer, Credentials and tools, Signed-in tools.</p>
    </div>
  );
}

const field = (params: URLSearchParams, name: string): string | undefined => params.get(name) ?? undefined;

/** /oauth/authorize/: a tool asks to act as the person. */
export function OAuthAuthorise() {
  const { api } = useData();
  const ready = useSignedIn();
  const { busy, problem, attempt } = useAttempt();
  const [request, setRequest] = useState<Record<string, string | undefined> | undefined>();
  const [read, setRead] = useState<Output<'readOAuthAuthorisation'> | 'leaving' | undefined>();
  useEffect(() => {
    if (!ready) return;
    const params = new URLSearchParams(window.location.search);
    const asked = {
      clientId: field(params, 'client_id'), redirectUri: field(params, 'redirect_uri'), responseType: field(params, 'response_type'),
      scope: field(params, 'scope'), state: field(params, 'state'), codeChallenge: field(params, 'code_challenge'),
      codeChallengeMethod: field(params, 'code_challenge_method'), resource: field(params, 'resource'),
    };
    const query = Object.fromEntries(Object.entries(asked).filter(([, v]) => v !== undefined)) as Record<string, string>;
    setRequest(query);
    void (async () => {
      const answer = await api.call('readOAuthAuthorisation', { query });
      if (answer.outcome === 'redirect') {
        setRead('leaving');
        window.location.assign(answer.redirectUrl);
      } else {
        setRead(answer);
      }
    })().catch(() => setRead({ outcome: 'refused', error: 'server_error', description: 'Silo could not read this sign-in. Start again from the tool.' }));
  }, [ready]);

  if (!ready || read === undefined) return <EntryFrame title="Signing in to a tool" foot={HOME}><p role="status">Reading what it asks for…</p></EntryFrame>;
  if (read === 'leaving') return <EntryFrame title="Returning you to the tool" foot={HOME}><p role="status">Going back…</p></EntryFrame>;
  if (read.outcome === 'refused') {
    return <EntryFrame title="This sign-in cannot go on" foot={HOME}><p>{read.description}</p></EntryFrame>;
  }
  if (read.outcome === 'redirect') return null;
  const decide = (allow: boolean, scopes: string[]) => attempt(async () => {
    const { redirectUrl } = await api.call('decideOAuthAuthorisation', {
      body: { request: request as never, allow, ...(allow ? { scopes: scopes as never } : {}) },
    });
    setRead('leaving');
    window.location.assign(redirectUrl);
  });
  return (
    <EntryFrame title={`Allow ${read.client.name} to use Silo as you?`} foot={HOME}>
      <Choice client={read.client} requested={read.requested} allowed={read.allowed} busy={busy} problem={problem} onDecide={decide} />
    </EntryFrame>
  );
}

type DeviceAsk = Output<'readDeviceAuthorisation'>;

/** /oauth/device/: the code a device shows, typed here, then the same choice. */
export function OAuthDevice() {
  const { api } = useData();
  const ready = useSignedIn();
  const { busy, problem, attempt, clear } = useAttempt();
  const [code, setCode] = useState('');
  const [asked, setAsked] = useState<DeviceAsk | undefined>();
  const [decided, setDecided] = useState<'allowed' | 'denied' | undefined>();
  useEffect(() => {
    setCode(new URLSearchParams(window.location.search).get('code') ?? '');
  }, []);

  if (!ready) return <EntryFrame title="Connect a device" foot={HOME}><p role="status">Checking you are signed in…</p></EntryFrame>;
  if (decided !== undefined) {
    return (
      <EntryFrame title={decided === 'allowed' ? 'Done: go back to your device' : 'Not allowed'} foot={HOME}>
        <p>{decided === 'allowed' ? 'It is signed in as you and carries on by itself. You can sign it out from Developer, Credentials and tools.'
          : 'The device was told no. Nothing was shared.'}</p>
      </EntryFrame>
    );
  }
  if (asked === undefined) {
    const look = (event: FormEvent) => {
      event.preventDefault();
      attempt(async () => setAsked(await api.call('readDeviceAuthorisation', { query: { userCode: code.trim() } })));
    };
    return (
      <EntryFrame title="Connect a device" intro="Type the code your device shows, such as the Silo CLI on a server." foot={HOME}>
        <form className={styles.form} onSubmit={look}>
          <TextField label="Code" required autoComplete="off" spellCheck={false} value={code} placeholder="BCDF-GHJK"
            onChange={(e) => { setCode(e.target.value.toUpperCase()); clear(); }} />
          {problem !== undefined ? <Banner tone="danger" title="That code did not work">{problem}</Banner> : null}
          <Button type="submit" variant="primary" pending={busy} disabled={code.trim() === ''}>Continue</Button>
        </form>
      </EntryFrame>
    );
  }
  const decide = (allow: boolean, scopes: string[]) => attempt(async () => {
    const r = await api.call('decideDeviceAuthorisation', { body: { userCode: code.trim(), allow, ...(allow ? { scopes: scopes as never } : {}) } });
    setDecided(r.decision);
  });
  return (
    <EntryFrame title={`Allow ${asked.client.name} to use Silo as you?`} foot={HOME}>
      <Choice client={asked.client} requested={asked.requested} allowed={asked.allowed} busy={busy} problem={problem} onDecide={decide} />
    </EntryFrame>
  );
}
