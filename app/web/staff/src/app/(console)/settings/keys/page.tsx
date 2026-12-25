'use client';

// Your security keys (D-50, ENG-750): where the admin portal checks staff security keys itself, the keys you sign in
// with. Add a spare, so a lost key does not lock you out; remove one while another remains. A lost only key is
// removed by a colleague who manages staff, who gives you a code to enrol a new one.

import { useState } from 'react';
import { Banner } from '../../../../../../src/components/banner.component.tsx';
import { Button } from '../../../../../../src/components/button.component.tsx';
import { ConfirmDialog, Dialog } from '../../../../../../src/components/dialog.component.tsx';
import { FormActions, TextField } from '../../../../../../src/components/field.component.tsx';
import { Page, Section } from '../../../../../../src/components/page.component.tsx';
import { QueryView } from '../../../../../../src/components/query.component.tsx';
import { EmptyState, ErrorMessage } from '../../../../../../src/components/states.component.tsx';
import { DataTable } from '../../../../../../src/components/table.component.tsx';
import { Time } from '../../../../../../src/components/time.component.tsx';
import { useToast } from '../../../../../../src/components/toast.component.tsx';
import { staffCall } from '../../../../staff/client.ts';
import { readAgain, useStaffMutation, useStaffQuery, useStaffSelf, type StaffOut } from '../../../../staff/data.ts';
import { keyProblem, makeKey } from '../../../../staff/keys.ts';

type Key = StaffOut<'listStaffKeys'>['keys'][number];

function AddKey({ onClose }: { onClose: () => void }) {
  const say = useToast();
  const [name, setName] = useState('Spare key');
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const [error, setError] = useState<unknown>(undefined);
  return (
    <Dialog open onClose={onClose} title="Add a security key" busy={pending}
      description="Plug in or hold the new key ready. Your browser asks you to touch it.">
      <form onSubmit={async (e) => {
        e.preventDefault();
        setPending(true);
        setProblem(undefined);
        setError(undefined);
        try {
          const started = await staffCall('startStaffKeyAddition', {});
          await staffCall('addStaffKey', { body: { response: await makeKey(started.options), name: name.trim() } });
          readAgain();
          say(`${name.trim()} added`);
          onClose();
        } catch (failure) {
          const said = keyProblem(failure);
          if (said !== undefined) setProblem(said);
          else setError(failure);
          setPending(false);
        }
      }}>
        <TextField label="Name for this key" required value={name} maxLength={80} onChange={(e) => setName(e.target.value)}
          hint="So you can tell your keys apart, such as Blue key or Spare key." />
        {problem !== undefined ? <Banner tone="warn" title="The key was not added">{problem}</Banner> : null}
        {error !== undefined ? <ErrorMessage error={error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={pending} disabled={name.trim() === ''}>Add the key</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

export default function SecurityKeys() {
  const say = useToast();
  const me = useStaffSelf();
  const keys = useStaffQuery('listStaffKeys', {});
  const remove = useStaffMutation('removeStaffKey');
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Key | undefined>();
  const count = keys.data?.keys.length ?? 0;
  return (
    <Page title="Your security keys" actions={<Button variant="primary" icon="plus" onClick={() => setAdding(true)}>Add a security key</Button>}
      description="The keys you sign in to the staff console with, after your staff identity provider. Keep a spare: with only one, losing it locks you out until a colleague who manages staff gives you a new enrolment code.">
      {me?.keysChecked === false ? (
        <Banner tone="info" title="Your staff identity provider checks your key">This portal is set to trust the provider's own check, so the keys here are not asked for.</Banner>
      ) : null}
      <Section title="Keys">
        {count === 1 ? (
          <Banner tone="warn" title="Next: add a spare key" action={<Button size="sm" variant="primary" onClick={() => setAdding(true)}>Add a security key</Button>}>
            You have one key. Add another and keep it somewhere safe.
          </Banner>
        ) : null}
        {remove.error !== undefined ? <ErrorMessage error={remove.error} /> : null}
        <QueryView query={keys} what="Your security keys" isEmpty={(d) => d.keys.length === 0}
          empty={<EmptyState icon="key" title="No security key here">Add one to sign in with it.</EmptyState>}>
          {(d) => (
            <DataTable<Key> label="Your security keys" rows={d.keys} rowKey={(k) => k.id} columns={[
              { id: 'name', header: 'Name', primary: true, cell: (k) => k.name },
              { id: 'added', header: 'Added', cell: (k) => <Time value={k.createdAt} /> },
              { id: 'used', header: 'Last used', cell: (k) => (k.lastUsedAt === null ? 'Not yet' : <Time value={k.lastUsedAt} />) },
              { id: 'act', header: <span className="visually-hidden">Act</span>, align: 'end', cell: (k) => (
                <Button size="sm" disabled={d.keys.length < 2} title={d.keys.length < 2 ? 'Add another key before removing your only one' : undefined}
                  onClick={() => setRemoving(k)}>Remove</Button>
              ) },
            ]} />
          )}
        </QueryView>
      </Section>
      {adding ? <AddKey onClose={() => setAdding(false)} /> : null}
      <ConfirmDialog open={removing !== undefined} onClose={() => setRemoving(undefined)} title={`Remove ${removing?.name ?? 'the key'}?`}
        confirmLabel="Remove" tone="danger" onConfirm={() => remove.run({ params: { keyId: removing!.id } }).then((r) => {
          if (r.ok) say(`${removing!.name} removed`);
          return r;
        })}>
        <p>You can no longer sign in with it. Your other keys still work.</p>
      </ConfirmDialog>
    </Page>
  );
}
