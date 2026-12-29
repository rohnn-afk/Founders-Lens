import Link from 'next/link';
import { EntryShell } from './entry-shell';
import styles from './entry.module.css';

export default function NotFound() {
  return (
    <EntryShell>
      <main className={styles.statePage}>
        <h1>Page not found</h1>
        <p>This address may have changed or the page may be unavailable.</p>
        <Link className="auroraAction" href="/">Return home</Link>
      </main>
    </EntryShell>
  );
}
