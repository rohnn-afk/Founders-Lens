'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { Icon } from '../aurora/icon';
import styles from './workspace.module.css';

/** Shared landmarks and navigation for workspace routes. */
export function WorkspaceShell({ children, accountAction }: { children: ReactNode; accountAction?: ReactNode }) {
  const pathname = usePathname();
  useEffect(() => {
    document.getElementById('workspace-main')?.focus({ preventScroll: true });
  }, [pathname]);

  return <div className={styles['shell']} data-workspace-shell="">
    <a className={styles['skip']} href="#workspace-main">Skip to content</a>
    <header className={styles['header']}>
      <Link className={styles['brand']} href="/app" prefetch={false}>
        <span className="auroraMark" aria-hidden="true" />
        Founder&apos;s Lens
      </Link>
      {accountAction && <details className={styles['account']} onKeyDown={event => {
        if (event.key === 'Escape' && event.currentTarget.open) {
          event.currentTarget.open = false;
          event.currentTarget.querySelector('summary')?.focus();
        }
      }}><summary aria-label="Account"><Icon name="user" /></summary>
        <div className={styles['menu']}>{accountAction}</div>
      </details>}
    </header>
    <main id="workspace-main" tabIndex={-1} className={styles['main']}>{children}</main>
  </div>;
}

export function IdeaWorkspace({ title, summary, navigation, children }: {
  title: string; summary: string | null | undefined; navigation: ReactNode; children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return <div className={styles['workspaceFrame']}>
    <aside className={styles['workspaceRail']} data-open={open}>
      <div className={styles['railHeader']}>
        <Link href="/app" prefetch={false}><Icon name="back" /> All ideas</Link>
        <button type="button" className={styles['railToggle']} aria-controls="idea-navigation" aria-expanded={open}
          aria-label="Workspace menu" onClick={() => setOpen(value => !value)}>
          <span className={styles.toggleIcons} aria-hidden="true">
            <Icon name="menu" /><Icon name="close" />
          </span>
        </button>
      </div>
      <div className={styles['identityCard']}><Icon name="box" /><div><strong>{title}</strong>
        {summary && <p>{summary}</p>}</div></div>
      <nav id="idea-navigation" className={styles['railNav']} aria-label="Idea workspace"
        onKeyDown={event => {
          if (event.key !== 'Escape' || !open) return;
          event.currentTarget.closest('aside')?.querySelector('button')?.focus();
          setOpen(false);
        }}
        onClick={event => {
          if (event.target instanceof Element && event.target.closest('a, button[data-destination]')) {
            if (open) event.currentTarget.closest('aside')?.querySelector('button')?.focus();
            setOpen(false);
          }
        }}>{navigation}</nav>
    </aside>
    <div className={styles['workspaceContent']}>{children}</div>
  </div>;
}
