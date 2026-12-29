import type { ReactNode } from 'react';
import { Feedback } from '../features/aurora/feedback';
import { EntryShell } from './entry-shell';
import styles from './entry.module.css';

export function EntryState({ title, detail, tone, children }: {
  title: string; detail: ReactNode; tone: 'loading' | 'error'; children?: ReactNode;
}) {
  return <EntryShell><main className={styles.statePage}>
    <h1>{title}</h1>
    <Feedback tone={tone}>{detail}</Feedback>
    {children}
  </main></EntryShell>;
}
