import type { Metadata } from 'next';
import Link from 'next/link';
import styles from '../views/home/home.view.module.css';

export const metadata: Metadata = { title: 'No such page' };

export default function NotFound() {
  return (
    <main id="main" className={styles.page}>
      <h1 className={styles.title}>There is no page here</h1>
      <p className={styles.lead}>The address may be mistyped, or the page may have moved.</p>
      <Link href="/">Go to the home page</Link>
    </main>
  );
}
