'use client';

import { useLinkStatus } from 'next/link';
import styles from './entry.module.css';

export function EntryLinkStatus() {
  const { pending } = useLinkStatus();
  return <span className={styles.linkStatus} data-pending={pending} role="status">
    {pending && <><span className="auroraSpinner" aria-hidden="true" /><span className={styles.srOnly}>Opening workspace</span></>}
  </span>;
}
