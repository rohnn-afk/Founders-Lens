'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ActiveMemory, MemoryPatch, MemoryProvenance, MemoryRevision, Page } from './contracts';
import { MemoryReview } from './memory-review';
import { useWorkspace } from './workspace-provider';
import styles from './workspace.module.css';

type MemoryVersion = Pick<ActiveMemory, 'id' | 'version'>;

function Provenance({ value, ideaId }: { value: MemoryProvenance; ideaId: string }) {
  if (value.origin === 'FOUNDER_CORRECTION') return <p>Founder correction</p>;
  if (value.origin === 'REMOVAL') return <p>Removed by founder</p>;
  const source = value.source;
  return source.availability === 'AVAILABLE' && source.conversationId
    ? <Link href={'/app/ideas/' + encodeURIComponent(ideaId) + '/conversations/' +
        encodeURIComponent(source.conversationId)}>Source conversation</Link>
    : <p>{source.availability === 'UNAVAILABLE' ? 'Source unavailable' : 'Source not recorded'}</p>;
}

export function MemoryWorkspace({ ideaId }: { ideaId: string }) {
  const { api, scope, invalidateSession } = useWorkspace();
  const [page, setPage] = useState<Page<ActiveMemory>>();
  const [notice, setNotice] = useState('Loading approved memory…');
  const [draft, setDraft] = useState<MemoryVersion & { text: string }>();
  const [confirm, setConfirm] = useState<MemoryVersion>();
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<{ id: string; page?: Page<MemoryRevision>; notice?: string }>();
  const [lastChangedId, setLastChangedId] = useState<string>();
  const activeRequest = useRef<AbortController | null>(null);
  const historyRequest = useRef<AbortController | null>(null);
  const busy = useRef(false);

  const load = useCallback(async (cursor: string | null, afterDecision = false) => {
    if (!api.memories) return;
    activeRequest.current?.abort();
    const request = new AbortController();
    activeRequest.current = request;
    const signal = AbortSignal.any([request.signal, scope.signal]);
    if (!afterDecision) setNotice('Loading approved memory…');
    try {
      const reply = await api.memories(ideaId, cursor, signal);
      if (signal.aborted) return;
      if ('data' in reply) {
        setPage(reply.data);
        if (!afterDecision) setNotice(reply.data.items.length ? '' : 'No active approved memory.');
      } else {
        setPage(undefined);
        if (reply.status === 401) invalidateSession();
        setNotice(reply.status === 403 || reply.status === 404 ? 'Approved memory is unavailable.' :
          'Approved memory could not be loaded.');
      }
    } catch {
      if (!signal.aborted) { setPage(undefined); setNotice('Approved memory could not be loaded.'); }
    }
  }, [api, ideaId, invalidateSession, scope.signal]);

  useEffect(() => {
    void load(null);
    return () => { activeRequest.current?.abort(); historyRequest.current?.abort(); };
  }, [load]);

  async function loadHistory(id: string, cursor: string | null) {
    if (!api.memoryRevisions) return;
    historyRequest.current?.abort();
    const request = new AbortController();
    historyRequest.current = request;
    const signal = AbortSignal.any([request.signal, scope.signal]);
    setHistory({ id, notice: 'Loading revision history…' });
    try {
      const reply = await api.memoryRevisions(id, cursor, signal);
      if (signal.aborted) return;
      if ('data' in reply) setHistory({ id, page: reply.data });
      else {
        if (reply.status === 401) invalidateSession();
        setHistory({ id, notice: 'Revision history is unavailable.' });
      }
    } catch {
      if (!signal.aborted) setHistory({ id, notice: 'Revision history is unavailable.' });
    }
  }

  async function change(intent: MemoryVersion, body: MemoryPatch) {
    if (busy.current || !api.patchMemory) return;
    busy.current = true;
    setSaving(true);
    setNotice('Saving memory change…');
    setHistory(undefined);
    historyRequest.current?.abort();
    try {
      const reply = await api.patchMemory(ideaId, intent.id, intent.version, body, scope.signal);
      if (scope.signal.aborted) return;
      if ('data' in reply) {
        const removed = reply.data.status === 'REMOVED';
        if (removed) {
          setLastChangedId(intent.id);
          setPage(current => current && { ...current, items: current.items.filter(row => row.id !== intent.id) });
        }
        setNotice(removed ? 'Removed from approved memory.' : 'Memory correction saved.');
      } else {
        if (reply.status === 401) invalidateSession();
        if (reply.status === 403 || reply.status === 404) {
          setPage(undefined);
          setLastChangedId(undefined);
        } else setLastChangedId(intent.id);
        setNotice(reply.status === 412 || reply.status === 409 ? 'The memory could not be changed. Review the current version.' :
          'The change could not be confirmed. Check the current version and revision history before trying again.');
      }
    } catch {
      if (!scope.signal.aborted) {
        setLastChangedId(intent.id);
        setNotice('The change could not be confirmed. Check the current version and revision history.');
      }
    } finally {
      if (!scope.signal.aborted) {
        setDraft(undefined);
        setConfirm(undefined);
        await load(null, true);
        setSaving(false);
      }
      busy.current = false;
    }
  }

  return <div className={styles['memoryLayout']}>
    <MemoryReview ideaId={ideaId} onDecided={() => void load(null)} />
    <section aria-label="Approved memory" className={styles['messages']}>
      <h2>Approved memory</h2>
      <p role="status">{notice}</p>
      <button type="button" disabled={saving} onClick={() => void load(null)}>Refresh approved memory</button>
      {page?.items.map(item => <article className={styles['record']} key={item.id}>
        <h3>{item.kind.toLowerCase()}</h3>
        <p>{item.text}</p>
        <Provenance value={item.provenance} ideaId={ideaId} />
        <button type="button" disabled={saving}
          onClick={() => { setConfirm(undefined); setDraft({ id: item.id, version: item.version, text: item.text }); }}>Correct memory</button>
        <button type="button" disabled={saving}
          onClick={() => { setDraft(undefined); setConfirm({ id: item.id, version: item.version }); }}>Remove memory</button>
        <button type="button" disabled={saving} onClick={() => void loadHistory(item.id, null)}>View revisions</button>
        {((draft?.id === item.id && draft.version !== item.version) ||
          (confirm?.id === item.id && confirm.version !== item.version)) &&
          <p role="status">This memory changed. Review the current version before starting again.</p>}
        {draft?.id === item.id && draft.version === item.version && <>
          <label>Corrected memory text
            <textarea value={draft.text} disabled={saving} onChange={event => setDraft({ ...draft, text: event.target.value })} />
          </label>
          <button type="button" disabled={saving || !draft.text.trim() || Array.from(draft.text).length > 5000}
            onClick={() => void change(draft, { text: draft.text })}>Save correction</button>
          <button type="button" disabled={saving} onClick={() => setDraft(undefined)}>Cancel correction</button>
        </>}
        {confirm?.id === item.id && confirm.version === item.version && <>
          <p>Removal excludes this memory from future AI context. It does not erase authorized history or data already sent for processing.</p>
          <button type="button" disabled={saving} onClick={() => void change(confirm, { status: 'REMOVED' })}>Confirm removal</button>
          <button type="button" disabled={saving} onClick={() => setConfirm(undefined)}>Cancel removal</button>
        </>}
      </article>)}
      {page?.page.nextCursor && <button type="button" disabled={saving}
        onClick={() => void load(page.page.nextCursor)}>Next approved memories</button>}
      {lastChangedId && <button type="button" disabled={saving} onClick={() => void loadHistory(lastChangedId, null)}>
        View last changed memory history
      </button>}
      {history && <section aria-label="Memory revision history">
        <h3>Revision history</h3>
        <button type="button" onClick={() => { historyRequest.current?.abort(); setHistory(undefined); }}>Close revisions</button>
        {history.notice && <p role="status">{history.notice}</p>}
        {history.page?.items.map(row => <article key={row.id}>
          <h4>Version {row.version}</h4>
          {row.text && <p>{row.text}</p>}
          <Provenance value={row.provenance} ideaId={ideaId} />
        </article>)}
        {history.page?.page.nextCursor && <button type="button"
          onClick={() => void loadHistory(history.id, history.page?.page.nextCursor ?? null)}>Next revisions</button>}
      </section>}
    </section>
  </div>;
}
