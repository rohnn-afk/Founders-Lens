'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import styles from './workspace.module.css';

/** Shared landmarks and navigation for workspace routes. */
export function WorkspaceShell({ children, accountAction }: { children: ReactNode; accountAction?: ReactNode }) {
  const pathname = usePathname();
  const mobileNav = useRef<HTMLDetailsElement>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const ideaLink = <Link href="/app" prefetch={false} onClick={() => {
    if (mobileNav.current?.open) {
      mobileNav.current.open = false;
      if (pathname === '/app') document.getElementById('workspace-main')?.focus({ preventScroll: true });
    }
  }}
    aria-current={pathname === '/app' ? 'page' : pathname.startsWith('/app/ideas/') ? 'location' : undefined}>
    My ideas
  </Link>;
  useEffect(() => {
    // Keep keyboard and assistive-technology users oriented after a route
    // change. Background revalidation does not move focus.
    if (mobileNav.current) mobileNav.current.open = false;
    document.getElementById('workspace-main')?.focus({ preventScroll: true });
  }, [pathname]);

  return (
    <div className={styles['shell']} data-workspace-shell="">
      <a className={styles['skip']} href="#workspace-main">Skip to content</a>
      <header className={styles['header']}>
        <details ref={mobileNav} className={styles['mobileNav']}>
          <summary>Menu</summary>
          <nav aria-label="Workspace" className={styles['menu']}>{ideaLink}</nav>
        </details>
        <Link className={styles['brand']} href="/" prefetch={false}>
          <span className={styles['brandMark']} aria-hidden="true" />
          Founder&apos;s Lens
        </Link>
        <button type="button" className={styles['sidebarToggle']} aria-expanded={sidebarOpen}
          aria-controls="workspace-sidebar" onClick={() => setSidebarOpen(open => !open)}>
          {sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
        </button>
        {accountAction ? <details className={styles['account']} onKeyDown={event => {
          if (event.key === 'Escape' && event.currentTarget.open) {
            event.currentTarget.open = false;
            event.currentTarget.querySelector('summary')?.focus();
          }
        }}>
          <summary>Account</summary>
          <div className={styles['menu']}>{accountAction}</div>
        </details> : null}
      </header>
      <div className={styles['body']}>
        <nav id="workspace-sidebar" aria-label="Workspace" className={styles['sidebar']} hidden={!sidebarOpen}>{ideaLink}</nav>
        <main id="workspace-main" tabIndex={-1} className={styles['main']}>
          {children}
        </main>
      </div>
    </div>
  );
}
