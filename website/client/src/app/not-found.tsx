import type { Metadata } from 'next';
import { LinkButton } from '../components/button.component.tsx';
import styles from './notFound.module.css';

export const metadata: Metadata = { title: 'No such page' };

export default function NotFound() {
  return (
    <main id="main" className={styles.page}>
      <p className={styles.code}>404</p>
      <h1 className={styles.title}>There is no page here</h1>
      <p className={styles.lead}>The address may be mistyped, or the page may have moved.</p>
      <LinkButton href="/" arrow>Go to the home page</LinkButton>
    </main>
  );
}
