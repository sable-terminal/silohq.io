'use client';

// Signing in to the staff console (ENG-745): through the staff identity provider only, as the admin portal requires,
// with the strength it demands (a security key unless configured otherwise). The flow's binding is kept in this tab
// alone, so only this tab can finish it; the provider sends the member of staff back to /sso/callback/.

import { useState } from 'react';
import { Button } from '../../../../src/components/button.component.tsx';
import { ErrorMessage } from '../../../../src/components/states.component.tsx';
import { EntryFrame } from '../../../../src/views/entry/frame.view.tsx';
import styles from '../../../../src/views/settings/settings.view.module.css';
import { staffCall } from '../../staff/client.ts';
import { returnPath } from '../../staff/shell.tsx';
import { SIGN_IN_KEY } from '../../staff/signIn.ts';

export default function SignIn() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  return (
    <EntryFrame title="Sign in to the staff console" intro="Silo staff only. You sign in with Silo's staff identity provider and your security key."
      foot={<span>Customers sign in at their own organisation&apos;s Silo.</span>}>
      <div className={styles.form}>
        {error !== undefined ? <ErrorMessage error={error} /> : null}
        <Button variant="primary" pending={pending} onClick={async () => {
          setPending(true);
          setError(undefined);
          try {
            const started = await staffCall('startStaffSignIn');
            const next = returnPath(new URLSearchParams(window.location.search).get('next'));
            window.sessionStorage.setItem(SIGN_IN_KEY, JSON.stringify({ binding: started.binding, next }));
            window.location.assign(started.redirectUrl);
          } catch (e) {
            setError(e);
            setPending(false);
          }
        }}>Sign in with the staff identity provider</Button>
      </div>
    </EntryFrame>
  );
}
