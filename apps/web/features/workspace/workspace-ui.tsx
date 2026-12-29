'use client';

import Link from 'next/link';
import { useEffect, useRef, type ReactNode } from 'react';
import type { Idea } from './contracts';
import styles from './workspace.module.css';

import { Icon } from '../aurora/icon';

export function WorkspaceDialog({ title, close, busy, children }: {
  title: string; close(): void; busy?: boolean; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    element?.querySelector<HTMLElement>('input:not(:disabled), textarea:not(:disabled)')?.focus();
    return () => element?.close();
  }, []);
  return <dialog ref={dialog} className={styles['dialog']} aria-label={title} onCancel={event => {
    event.preventDefault();
    if (!busy) close();
  }}>
    <div className={styles['dialogHeader']}><h2>{title}</h2><button type="button" aria-label="Close dialog"
      disabled={busy} onClick={close}><Icon name="close" /></button></div>
    {children}
  </dialog>;
}

export function IdeaCard({ idea, open, edit }: { idea: Idea; open: boolean; edit?: (() => void) | undefined }) {
  const available = idea.status === 'ACTIVE' || idea.status === 'ARCHIVED';
  const accent = idea.id.split('').reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 3;
  return <li data-accent={accent}>
    <div className={styles['ideaCover']}><span className={styles['coverIcon']}><Icon name="box" /></span></div>
    {edit && <details className={styles['cardMenu']} onKeyDown={event => {
      if (event.key !== 'Escape' || !event.currentTarget.open) return;
      event.currentTarget.open = false;
      event.currentTarget.querySelector('summary')?.focus();
    }}>
      <summary aria-label={'Actions for ' + idea.title}><Icon name="more" /></summary>
      <div className={styles['menu']}><button type="button" onClick={event => {
        const menu = event.currentTarget.closest('details');
        menu?.querySelector('summary')?.focus();
        if (menu) menu.open = false;
        edit();
      }}>Edit idea</button></div>
    </details>}
    <div className={styles['ideaDescription']}>
      <h2>{available ? idea.title : 'Idea unavailable'}</h2>
      {available && idea.summary && <p>{idea.summary}</p>}
      {idea.status === 'ARCHIVED' && <p>Archived (read only)</p>}
    </div>
    {available && open && <Link className={styles['openIdea']} prefetch={false}
      href={'/app/ideas/' + encodeURIComponent(idea.id) + '/think'}
      aria-label={'Open workspace: ' + idea.title}>Open workspace <Icon name="arrow" /></Link>}
  </li>;
}
