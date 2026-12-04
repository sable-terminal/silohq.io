'use client';

// What the person is viewing (spec 38.9's Lens chip; the production UI, 3 Dec: nobody has to understand a Lens to use
// Silo): everything they may see, as the organisation shares it, unless they choose one of their Lenses, which applies
// across Explore, object views, the canvas and Findings (Ask reads everything the person may see, and says so in its
// box). A Lens belongs to the membership; the one chosen is kept in this browser for that membership.

import Link from 'next/link';
import { Button } from '../components/button.component.tsx';
import { Icon } from '../components/icon.component.tsx';
import { Popover } from '../components/popover.component.tsx';
import { ErrorMessage, Loading } from '../components/states.component.tsx';
import { useQuery } from '../data/query.data.ts';
import { useWorkspace } from './context.shell.tsx';
import styles from './lens.shell.module.css';

export function LensChip() {
  const workspace = useWorkspace();
  const label = workspace.lens === undefined ? 'Everything' : workspace.lens.name;
  return (
    <Popover label="What you are viewing" side="bottom" align="start" className={styles.panel}
      open={workspace.panel?.name === 'lens'}
      onOpenChange={(open) => (open ? workspace.panel?.name !== 'lens' && workspace.openPanel('lens') : workspace.panel?.name === 'lens' && workspace.closePanel())}
      renderTrigger={(props) => (
        <Button {...props} variant="ghost" icon="lens" iconEnd="chevronDown" className={styles.chip} aria-label={`Lens: viewing ${label}. Change what you are viewing`}>
          <span className={styles.chipText}><span className={styles.chipLead}>Viewing</span> {label}</span>
        </Button>
      )}>
      {(close) => <LensList close={close} />}
    </Popover>
  );
}

function LensList({ close }: { close: () => void }) {
  const workspace = useWorkspace();
  const mine = useQuery('listRecognitionLenses', {});
  const shared = useQuery('listSharedRecognitionLenses', {});
  const choose = (lens: { id: string; name: string } | undefined) => {
    workspace.setLens(lens);
    close();
  };
  const option = (lens: { id: string; name: string } | undefined, detail?: string) => {
    const chosen = workspace.lens?.id === lens?.id;
    return (
      <li key={lens?.id ?? 'none'}>
        <button type="button" className={styles.option} aria-pressed={chosen} onClick={() => choose(lens)}>
          <span className={styles.tick}>{chosen ? <Icon name="check" size={14} /> : null}</span>
          <span className={styles.text}>
            <span>{lens?.name ?? 'Everything'}</span>
            <span className={styles.detail}>{detail ?? (lens === undefined ? 'All you may see, as your organisation shares it' : '')}</span>
          </span>
        </button>
      </li>
    );
  };
  return (
    <div className={styles.body}>
      <p className={styles.intro}>You see everything you may, as your organisation shares it. If you like, view it through one of your Lenses: a private layer of your own decisions about findings, the objects you gather and the links you rely on.</p>
      <ul className={styles.list}>
        {option(undefined)}
        {mine.data?.lenses.map((lens) => option({ id: lens.id, name: lens.name }, 'Yours'))}
        {shared.data?.lenses.map((lens) => option({ id: lens.id, name: lens.name }, 'Shared with you'))}
      </ul>
      {mine.status === 'loading' ? <Loading label="Loading your Lenses" block={false} /> : null}
      {mine.status === 'error' ? <ErrorMessage error={mine.error} onRetry={mine.refetch} /> : null}
      <div className={styles.foot}>
        <Link href="/explorer/lenses/?new=1" onClick={close}>New Lens</Link>
        <Link href="/explorer/lenses/" onClick={close}>Manage Lenses</Link>
      </div>
    </div>
  );
}
