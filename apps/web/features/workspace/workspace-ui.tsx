'use client';

import Link from 'next/link';
import { useEffect, useRef, type ReactNode } from 'react';
import type { Idea } from './contracts';
import styles from './workspace.module.css';

const paths = {
  plus: 'M12 5v14M5 12h14', arrow: 'M4 12h15m-6-6 6 6-6 6',
  back: 'm14 6-6 6 6 6', more: 'M5 12h.01M12 12h.01M19 12h.01',
  box: 'm12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm0 9 8-4.5M12 12 4 7.5M12 12v9',
  chat: 'M21 11.5a8 8 0 0 1-8 8H4l1.5-4A8 8 0 1 1 21 11.5Z',
  layers: 'm12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5m-18 4 9 5 9-5',
  search: 'M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0Zm-1.5 4.5L21 21',
  target: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-5 0a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  flask: 'M9 3h6m-5 0v7L4 19a1 1 0 0 0 1 2h14a1 1 0 0 0 1-2l-6-9V3M7 16h10',
  book: 'M12 6C8 3 5 4 3 5v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-2-1-5-2-9 1Zm0 0v14',
  user: 'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21a8 8 0 0 1 16 0',
  send: 'm3 10 18-7-7 18-3-8-8-3Zm8 3L21 3',
  menu: 'M4 6h16M4 12h16M4 18h16', close: 'm6 6 12 12M18 6 6 18'
};

export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg className={styles['icon']} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={name === 'more' ? 3 : 1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

export function WorkspaceDialog({ title, close, busy, children }: {
  title: string; close(): void; busy?: boolean; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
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
