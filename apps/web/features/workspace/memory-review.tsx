'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MemoryDecision, MemoryProposal, Page } from './contracts';
import { useWorkspace } from './workspace-provider';
import styles from './workspace.module.css';

export function MemoryReview({ ideaId, onDecided }: { ideaId: string; onDecided: () => void }) {
  const { api, scope, invalidateSession } = useWorkspace();
  const [page, setPage] = useState<Page<MemoryProposal>>();
  const [notice, setNotice] = useState('Loading memory proposals…');
  const [editing, setEditing] = useState<Pick<MemoryProposal, 'id' | 'version'> & { text: string }>();
  const [pending, setPending] = useState<MemoryDecision>();
  const activeRequest = useRef<AbortController | null>(null);
  const busy = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const load = useCallback(async (cursor: string | null, signal: AbortSignal, preserveNotice = false) => {
    if (!api.memoryProposals) return;
    activeRequest.current?.abort();
    const request = new AbortController();
    activeRequest.current = request;
    const observed = AbortSignal.any([signal, request.signal]);
    if (!preserveNotice) setNotice('Loading memory proposals…');
    try {
      const reply = await api.memoryProposals(ideaId, cursor, observed);
      if (observed.aborted) return;
      if ('data' in reply) {
        setPage(reply.data);
        if (!preserveNotice) setNotice(reply.data.items.length ? '' : 'No pending memory proposals.');
      } else {
        setPage(undefined);
        if (reply.status === 401) invalidateSession();
        setNotice(reply.status === 401 || reply.status === 403 || reply.status === 404
          ? 'Memory review access is unavailable.' : 'Memory proposals are temporarily unavailable.');
      }
    } catch {
      if (!observed.aborted) { setPage(undefined); setNotice('Memory proposals are temporarily unavailable.'); }
    }
  }, [api, ideaId, invalidateSession]);
  useEffect(() => {
    const request = new AbortController();
    void load(null, AbortSignal.any([request.signal, scope.signal]));
    return () => request.abort();
  }, [load, scope]);

  async function review(decision: MemoryDecision) {
    if (busy.current || !api.reviewMemory) return;
    busy.current = true;
    setPending(decision);
    setSubmitting(true);
    setNotice('Submitting memory decision…');
    try {
      const reply = await api.reviewMemory(ideaId, decision, scope.signal);
      if (scope.signal.aborted) return;
      if ('data' in reply) {
        setPending(undefined);
        setEditing(undefined);
        setNotice(decision.action === 'dismiss' ? 'Memory proposal dismissed.' : 'Memory approved.');
        onDecided();
        await load(null, scope.signal, true);
      } else if (reply.status === 503 || reply.status === 500 || reply.status === 429) {
        setNotice('The outcome could not be confirmed. Retry the same decision.');
      } else {
        setPending(undefined);
        setEditing(undefined);
        if (reply.status === 401) invalidateSession();
        if (reply.status === 412 || reply.status === 409) onDecided();
        setNotice(reply.status === 412 || reply.status === 409
          ? 'The proposal or its target changed. Review the current proposal before deciding again.'
          : 'The memory decision could not be made.');
        await load(null, scope.signal, true);
      }
    } catch {
      if (!scope.signal.aborted) setNotice('The outcome could not be confirmed. Retry the same decision.');
    } finally {
      busy.current = false;
      if (!scope.signal.aborted) setSubmitting(false);
    }
  }

  function decide(item: Pick<MemoryProposal, 'id' | 'version'>, action: MemoryDecision['action'], approvedText?: string) {
    void review({ id: item.id, version: item.version, key: crypto.randomUUID(), action,
      ...(approvedText !== undefined && { approvedText }) });
  }

  return <section aria-label="Memory review" className={styles['messages']}>
    <h2>Memory proposals</h2>
    <p role="status">{notice}</p>
    <button type="button" disabled={Boolean(pending)} onClick={() => void load(null, scope.signal)}>Refresh proposals</button>
    {pending && !submitting && <button type="button" onClick={() => void review(pending)}>Retry decision</button>}
    {page?.items.map(item => <article className={styles['record']} key={item.id}>
      <h3>{item.kind.toLowerCase()}</h3>
      <p>{item.proposedText}</p>
      {item.source.availability === 'AVAILABLE' && item.source.conversationId
        ? <Link href={'/app/ideas/' + encodeURIComponent(ideaId) + '/conversations/' +
            encodeURIComponent(item.source.conversationId)}>Source conversation</Link>
        : <p>Source {item.source.availability === 'UNKNOWN' ? 'not recorded' : 'unavailable'}</p>}
      {editing?.id === item.id && editing.version !== item.version &&
        <p role="status">This proposal changed. Review the current version before editing again.</p>}
      {editing?.id === item.id && editing.version === item.version ? <>
        <label>Approved memory text
          <textarea value={editing.text} disabled={Boolean(pending)} onChange={event => setEditing({ ...editing, text: event.target.value })} />
        </label>
        <button type="button" disabled={Boolean(pending) || !editing.text.trim() || Array.from(editing.text).length > 5000}
          onClick={() => decide(editing, 'accept', editing.text)}>Approve edited text</button>
        <button type="button" disabled={Boolean(pending)} onClick={() => setEditing(undefined)}>Cancel edit</button>
      </> : <>
        <button type="button" disabled={Boolean(pending) || item.source.messageRole !== 'USER'}
          onClick={() => decide(item, 'accept')}>Approve</button>
        <button type="button" disabled={Boolean(pending) || item.source.messageRole !== 'USER'}
          onClick={() => setEditing({ id: item.id, version: item.version, text: item.proposedText })}>Edit and approve</button>
      </>}
      <button type="button" disabled={Boolean(pending)} onClick={() => decide(item, 'dismiss')}>Dismiss</button>
    </article>)}
    {page?.page.nextCursor && <button type="button" disabled={Boolean(pending)}
      onClick={() => void load(page.page.nextCursor, scope.signal)}>Next proposals</button>}
  </section>;
}
