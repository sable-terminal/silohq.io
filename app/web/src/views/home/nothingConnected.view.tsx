// Home's Systems card before anything is connected (ENG-855): Silo's "nothing here yet" farm (ENG-856), and what will be
// here, in words.

import { NothingYet } from '../../components/nothingYet.component.tsx';
import styles from './nothingConnected.view.module.css';

export function NothingConnected() {
  return (
    <div className={styles.nothing}>
      <NothingYet className={styles.art} />
      <p className={styles.title}>Nothing connected yet</p>
      <p className={styles.text}>Silo connects to any system: an app with an API, a database, or files. Each one appears here with how it stands.</p>
    </div>
  );
}
