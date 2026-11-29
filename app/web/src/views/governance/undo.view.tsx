'use client';

// Whether a change can be undone (D347), said wherever the change is shown before and after it
// runs: in its preview, where it is approved and run, and on its receipt. Possible, only partly,
// or not at all, with each reason in words. Something that cannot be undone needs the person
// proposing, approving or running it to tick that they understand; the button stays disabled
// until they do.

import type { Output } from '../../api/client.api.ts';
import { Banner } from '../../components/banner.component.tsx';
import { Checkbox } from '../../components/field.component.tsx';
import { formatNumber } from '../../utils/format.util.ts';
import { Time } from '../../components/time.component.tsx';
import styles from './undo.view.module.css';

export type UndoStatement = NonNullable<NonNullable<Output<'getMutation'>['preview']>['undo']>;

const TITLES: Record<UndoStatement['status'], string> = {
  possible: 'It can be undone',
  partial: 'It can only partly be undone',
  impossible: 'It cannot be undone',
};

/** The statement: its status as the title, its reasons below, and until when undo stays possible. */
export function UndoNotice({ undo, ran = false }: { undo: UndoStatement; ran?: boolean }) {
  const tone = undo.status === 'impossible' ? 'danger' : undo.status === 'partial' ? 'warn' : 'ok';
  return (
    <Banner tone={tone} title={ran ? TITLES[undo.status].replace('It can', 'It can still').replace('It cannot', 'It can no longer') : TITLES[undo.status]}>
      {undo.reasons.length > 0 ? (
        <ul className={styles.reasons}>
          {undo.reasons.map((r, i) => (
            <li key={i} data-level={r.level}>
              {r.text}
              {r.records !== undefined ? <span className={styles.records}> ({formatNumber(r.records)} {r.records === 1 ? 'record' : 'records'})</span> : null}
            </li>
          ))}
        </ul>
      ) : undo.status === 'possible' && !ran ? <p className={styles.line}>A revert puts every record back as it was before, from the receipt.</p> : null}
      {undo.until !== null && undo.status !== 'impossible' ? (
        <p className={styles.line}>Until <Time value={undo.until} />, when the receipt&rsquo;s values are purged.</p>
      ) : null}
    </Banner>
  );
}

/** The tick a person gives before something that cannot be undone runs. */
export function UndoConfirm({ undo, checked, onChange, doing }: {
  undo: Pick<UndoStatement, 'status'>; checked: boolean; onChange: (checked: boolean) => void;
  /** What they are about to do: "propose", "approve" or "run". */
  doing: string;
}) {
  const what = undo.status === 'impossible' ? 'this cannot be undone' : 'part of this cannot be undone';
  return (
    <Checkbox label={`I understand ${what}, and I want to ${doing} it`} checked={checked} onChange={(e) => onChange(e.target.checked)} />
  );
}
