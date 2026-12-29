import Link from 'next/link';
import type { ReactNode } from 'react';
import styles from './entry.module.css';

export function EntryShell({ children, home = false }: { children: ReactNode; home?: boolean }) {
  return <div className={`aurora ${styles.shell}`}>
    <header className={styles.header}>
      <Link className={styles.brand} href="/" prefetch={false}>
        <span className="auroraMark" aria-hidden="true" /> Founder&apos;s Lens
      </Link>
      {home && <Link className={styles.accountLink} href="/sign-in" prefetch={false}>Sign in</Link>}
    </header>
    {children}
  </div>;
}
