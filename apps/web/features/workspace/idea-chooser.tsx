// Idea chooser view. It renders one authorized page and submits explicit
// creation intents through the workspace controllers.
'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useState, type FormEvent } from 'react';
import type { Idea } from './contracts';
import type { CreateResult } from './create-controller';
import { createNotice, readNotice, useWorkspace, useWorkspaceRead } from './workspace-provider';
import styles from './workspace.module.css';

export function IdeaChooser() {
  const workspace = useWorkspace();
  const router = useRouter();
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [revision, setRevision] = useState(0);
  const [title, setTitle] = useState('');
  const [creating, setCreating] = useState(false);
  const [creation, setCreation] = useState<CreateResult<Idea>['kind']>();
  const cursor = cursors.at(-1) ?? null;
  const load = useCallback(({ api, scope, reads }: typeof workspace) => {
    return reads.read(scope, ['ideas', cursor], signal => api.ideas(cursor, signal), revision === 0);
  }, [cursor, revision]);
  const result = useWorkspaceRead(load);
  const retry = () => setRevision(value => value + 1);

  async function create(retryIntent: boolean) {
    const { commands, scope, reads, invalidateSession } = workspace;
    setCreation('pending');
    const outcome = await commands.submitIdea(scope, retryIntent ? undefined : { title });
    if (!reads.isCurrent(scope)) return;
    if (outcome.kind === 'signed-out' || outcome.kind === 'blocked') return invalidateSession();
    setCreation(outcome.kind);
    if (outcome.kind === 'created') router.push('/app/ideas/' + encodeURIComponent(outcome.data.id) + '/think');
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void create(false);
  }

  return <>
    <header className={styles['dashboardHeader']}>
      <h1>My ideas</h1>
      <button className={styles['primary']} aria-expanded={creating} aria-controls="idea-create"
        onClick={() => setCreating(value => !value)}>{creating ? 'Close new idea form' : 'New idea'}</button>
    </header>
    <section id="idea-create" className={styles['ideaCreate']} aria-labelledby="idea-create-heading"
      hidden={!creating && !workspace.commands.ideaUncertain()}>
      <h2 id="idea-create-heading">Create an idea</h2>
      {createNotice(creation)}
      {creation === 'uncertain' || workspace.commands.ideaUncertain()
        ? <><p role="status">Creation could not be confirmed. Retrying uses the original idea and key.</p>
          <button className={styles['primary']} disabled={creation === 'pending'} onClick={() => void create(true)}>Retry original idea</button></>
        : <form onSubmit={submit} className={styles['form']}>
          <label htmlFor="idea-title">Idea title</label>
          <input id="idea-title" required value={title} onChange={event => setTitle(event.target.value)} />
          <button className={styles['primary']} disabled={creation === 'pending'}>Create idea</button>
        </form>}
    </section>
    {result.kind !== 'ready' ? readNotice(result.kind, retry) : <>
      {result.data.items.length === 0 && <p role="status">{cursor ? 'No ideas on this page.' : 'Your first idea starts with a conversation.'}</p>}
      {result.data.items.length > 0 && <ul className={styles['list'] + ' ' + styles['ideaGrid']}>
        {result.data.items.map(idea => {
          const available = idea.status === 'ACTIVE' || idea.status === 'ARCHIVED';
          return <li key={idea.id}>
            <div className={styles['ideaCover']} aria-hidden="true" />
            <div className={styles['ideaDescription']}>
              <h2>{available ? idea.title : 'Idea unavailable'}</h2>
              {available && idea.summary && <p>{idea.summary}</p>}
              {idea.status === 'ARCHIVED' && <p>Archived (read only)</p>}
            </div>
            {available && <Link className={styles['openIdea']} prefetch={false}
              href={'/app/ideas/' + encodeURIComponent(idea.id) + '/think'}
              aria-label={'Open workspace: ' + idea.title}>Open workspace</Link>}
          </li>;
        })}
      </ul>}
      <nav aria-label="Idea pages" className={styles['actions']}>
        {cursors.length > 1 && <button onClick={() => setCursors(cursors.slice(0, -1))}>Previous page</button>}
        {result.data.page.hasMore && result.data.page.nextCursor && <button onClick={() => setCursors([...cursors, result.data.page.nextCursor])}>Next page</button>}
      </nav>
    </>}
  </>;
}
