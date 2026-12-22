// A list of items that open in place (the copy's "(DD)" items, ENG-704): each a title that opens to its words. Built on
// details and summary, so it works with a keyboard and a screen reader, and without script.

import styles from './disclosures.component.module.css';

export interface Disclosure { title: string; body: string }

export function Disclosures({ items }: { items: readonly Disclosure[] }) {
  return (
    <div className={styles.list}>
      {items.map((item) => (
        <details key={item.title} className={styles.item}>
          <summary className={styles.summary}>
            <span>{item.title}</span>
            <span className={styles.mark} aria-hidden="true" />
          </summary>
          <p className={styles.body}>{item.body}</p>
        </details>
      ))}
    </div>
  );
}
