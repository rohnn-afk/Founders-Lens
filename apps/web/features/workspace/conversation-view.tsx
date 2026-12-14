// Selected conversation view. It displays private data only after the controller
// verifies both the route's idea and the conversation's parent relationship.
'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Conversation, Message, MessageApi, Page, SavedMessageApi } from './contracts';
import { createGenerationController, isTerminal, type GenerationView } from './generation-controller';
import { createMessageController } from './message-controller';
import { readConversation, type ReadResult } from './read-controller';
import type { RecoveryStorage } from './submission-recovery-storage';
import { readNotice, useWorkspace, useWorkspaceRead } from './workspace-provider';
import { MemoryWorkspace } from './memory-management';
import { ResearchPanel } from './research-panel';
import { ValidationPanel } from './validation-panel';
import { Transcript } from './transcript';
import styles from './workspace.module.css';

export function ConversationView({ ideaId, conversationId }: { ideaId: string; conversationId: string }) {
  const [revision, setRevision] = useState(0);
  const { readOnly, savedMessages } = useWorkspace();
  const load = useCallback(({ reads, api, scope, recovery }: ReturnType<typeof useWorkspace>) => {
    void revision;
    return readConversation(reads, { ...api, async idea(id, signal) {
      const reply = await api.idea(id, signal);
      if (reads.isCurrent(scope) && reply.status === 200 && reply.data.id === ideaId &&
        ['DELETION_REQUESTED', 'PURGING', 'DELETED'].includes(reply.data.status)) recovery?.removeIdea(scope.account, ideaId);
      return reply;
    } }, scope, ideaId, conversationId);
  }, [conversationId, ideaId, revision]);
  const result = useWorkspaceRead(load);
  useEffect(() => {
    if (result.kind === 'missing') savedMessages?.clear(conversationId);
  }, [result.kind, savedMessages, conversationId]);
  if (result.kind !== 'ready') return <><h1>Conversation</h1>{readNotice(result.kind, () => setRevision(value => value + 1))}</>;
  const { idea, conversation } = result.data;
  const archived = idea.status === 'ARCHIVED' || conversation.status === 'ARCHIVED';
  return <>
    <header className={styles['pageHeader']}>
      <Link prefetch={false} href={'/app/ideas/' + encodeURIComponent(ideaId) + '/think'}>{idea.title}</Link>
      <h1>{conversation.title || 'Untitled conversation'}</h1>
    </header>
    {archived && <p className={styles['feedback']} role="status">Archived (read only)</p>}
    {conversation.canUpdateResearchConsent && !archived && !readOnly &&
      <ResearchConsent key={conversationId} conversation={conversation} />}
    {conversation.canReviewMemory && !archived && !readOnly && <MemoryWorkspace key={conversationId} ideaId={ideaId} />}
    <ConversationMessages ideaId={ideaId} conversationId={conversationId} archived={readOnly || archived} />
    {conversation.canResearch && !archived && !readOnly && <ResearchPanel key={ideaId} ideaId={ideaId} />}
    {conversation.canValidate && !archived && !readOnly && <ValidationPanel key={ideaId} ideaId={ideaId} />}
  </>;
}

function ResearchConsent({ conversation }: { conversation: Conversation }) {
  const { api, scope, reads, invalidateSession } = useWorkspace();
  const [observed, setObserved] = useState(conversation);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const current = conversation.version >= observed.version ? conversation : observed;

  async function act(enabled?: boolean) {
    if (pending.current || (enabled !== undefined && (needsRefresh || !api.updateResearchConsent))) return;
    const controller = new AbortController();
    pending.current = controller;
    const signal = AbortSignal.any([scope.signal, controller.signal]);
    setBusy(true);
    setNotice('');
    try {
      const reply = enabled === undefined ? await api.conversation(current.id, signal)
        : await api.updateResearchConsent?.(current.ideaId, current.id, current.version, enabled, signal);
      if (signal.aborted || !reads.isCurrent(scope)) return;
      if (reply?.status === 401 || reply?.status === 403 || reply?.status === 404) {
        invalidateSession(reply.status === 401 ? 'signed-out' : reply.status === 403 ? 'blocked' : 'unavailable');
      } else if (reply?.status === 200 && reply.data.ideaId === current.ideaId && reply.data.id === current.id) {
        setObserved(reply.data);
        setNeedsRefresh(false);
      } else {
        setNeedsRefresh(true);
        setNotice(reply?.status === 412 ? 'Consent changed. Check the current setting before deciding again.'
          : 'Consent could not be confirmed. Check the current setting.');
      }
    } catch {
      if (!signal.aborted && reads.isCurrent(scope)) {
        setNeedsRefresh(true);
        setNotice('Consent could not be confirmed. Check the current setting.');
      }
    } finally {
      pending.current = null;
      if (!signal.aborted && reads.isCurrent(scope)) setBusy(false);
    }
  }

  return <section aria-label="Proactive research">
    <p role="status">{needsRefresh ? 'Last confirmed: proactive research' : 'Proactive research'} {current.proactiveResearch ? 'On' : 'Off'}. {notice}</p>
    {needsRefresh ? <button type="button" disabled={busy} onClick={() => void act()}>Check current setting</button>
      : <button type="button" disabled={busy} onClick={() => void act(!current.proactiveResearch)}>
        {busy ? 'Saving setting…' : current.proactiveResearch ? 'Turn proactive research off' : 'Turn proactive research on'}
      </button>}
  </section>;
}

function ConversationMessages({ ideaId, conversationId, archived }: {
  ideaId: string; conversationId: string; archived: boolean;
}) {
  const { messageApi, recovery, savedMessages, canSaveMessages } = useWorkspace();
  // Prefer generation only when a complete generation transport is injected.
  if (messageApi?.generation && recovery) {
    return <MessagePanel api={messageApi} recovery={recovery} ideaId={ideaId} conversationId={conversationId} archived={archived} />;
  }
  if (savedMessages) return <SavedTranscript api={savedMessages} conversationId={conversationId} archived={archived || !canSaveMessages} />;
  if (!messageApi || !recovery) return null;
  return <MessagePanel api={messageApi} recovery={recovery} ideaId={ideaId} conversationId={conversationId} archived={archived} />;
}

/** Show committed turns and retain only the in-memory intent for an uncertain save. */
function SavedTranscript({ api, conversationId, archived }: { api: SavedMessageApi; conversationId: string; archived: boolean }) {
  const { scope, reads, invalidateSession } = useWorkspace();
  const [draft, setDraft] = useState(() => api.pending(conversationId) ?? '');
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const [notice, setNotice] = useState('');
  const [revision, refresh] = useState(0);
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const writerLifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const active = new AbortController();
    writerLifetime.current = active;
    return () => active.abort();
  }, []);
  const cursor = cursors.at(-1) ?? null;
  const load = useCallback((workspace: ReturnType<typeof useWorkspace>) => {
    void revision;
    return workspace.reads.read(workspace.scope, ['saved-messages', conversationId, cursor],
      signal => api.history(conversationId, cursor, signal));
  }, [api, conversationId, cursor, revision]);
  const history = useWorkspaceRead(load);
  const pending = api.pending(conversationId) !== undefined;
  useEffect(() => {
    if (history.kind !== 'missing') return;
    invalidateSession('unavailable');
  }, [invalidateSession, history.kind]);

  async function save(retry: boolean) {
    const lifetime = writerLifetime.current;
    if (!lifetime || lifetime.signal.aborted || inFlight.current || archived || history.kind !== 'ready') return;
    if (!retry && (!draft.trim() || Array.from(draft).length > 10_000)) {
      setNotice('Enter a message up to 10,000 characters.');
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setNotice('');
    const signal = AbortSignal.any([scope.signal, lifetime.signal]);
    const reply = await api.save(conversationId, retry ? undefined : draft, signal).finally(() => { inFlight.current = false; });
    if (signal.aborted || !reads.isCurrent(scope)) return;
    setSaving(false);
    if (reply.status === 401 || reply.status === 403 || reply.status === 404) {
      invalidateSession(reply.status === 401 ? 'signed-out' : reply.status === 403 ? 'blocked' : 'unavailable');
      return;
    }
    if (reply.status === 201) {
      setDraft('');
      setNotice('Message saved.');
      refresh(value => value + 1);
    } else if (reply.status === 409) setNotice('This save conflicts with an earlier request. Refresh the transcript before sending again.');
    else if (!api.pending(conversationId)) setNotice('The message could not be saved. Check the message and try again.');
  }

  return <section aria-label="Saved messages" className={styles['messages']}>
    <h2>Message history</h2>
    <TranscriptPages conversationId={conversationId} history={history} cursors={cursors} changePage={setCursors}
      archived={archived} retry={() => refresh(value => value + 1)} />
    {!archived && (history.kind === 'ready' || history.kind === 'loading') && <form className={styles['composer']} onSubmit={event => {
        event.preventDefault();
        if (history.kind !== 'ready') return;
        event.currentTarget.querySelector('textarea')?.focus({ preventScroll: true });
        void save(false);
      }}>
        <label htmlFor="save-message">Message</label>
        <textarea id="save-message" value={draft} required readOnly={saving || pending} onChange={event => setDraft(event.target.value)} />
        {pending ? <button type="button" disabled={saving || history.kind !== 'ready'} onClick={() => void save(true)}>Retry original message</button>
          : <button className={styles['primary']} type="submit" disabled={saving || history.kind !== 'ready' || !draft.trim()}>{saving ? 'Saving...' : 'Save message'}</button>}
    </form>}
    {saving ? <p role="status">Saving message…</p> : pending && history.kind === 'ready' && <p role="status">Save could not be confirmed.</p>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}

function MessagePanel({ api, recovery, ideaId, conversationId, archived }: {
  api: MessageApi; recovery: RecoveryStorage; ideaId: string; conversationId: string; archived: boolean;
}) {
  const { scope, reads, invalidateSession } = useWorkspace();
  const controller = useMemo(() => createMessageController(api, recovery, scope, ideaId, conversationId,
    reads.isCurrent, invalidateSession), [api, recovery, scope, ideaId, conversationId, reads, invalidateSession]);
  const [state, setState] = useState<ReturnType<typeof controller.state>>();
  const [draft, setDraft] = useState('');
  const [revision, refresh] = useState(0);
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const cursor = cursors.at(-1) ?? null;
  const [generation, setGeneration] = useState<GenerationView>({ observation: 'idle' });
  const observer = useRef<ReturnType<typeof createGenerationController> | null>(null);
  const reloadHistory = useCallback(() => refresh(value => value + 1), []);
  useEffect(() => { setState(controller.restore()); }, [controller]);
  useEffect(() => {
    if (!api.generation) return;
    const next = createGenerationController(api.generation, scope, conversationId, reads.isCurrent, value => {
      setGeneration(value);
      if (value.observation === 'blocked') setDraft('');
      if (value.value && isTerminal(value.value.status)) controller.clearPendingAttempt();
    }, reloadHistory, invalidateSession);
    observer.current = next;
    const pending = controller.pendingAttempt();
    if (pending) next.observe(pending);
    return () => { observer.current = null; next.stop(); };
  }, [api.generation, controller, conversationId, invalidateSession, reads, reloadHistory, scope]);
  const load = useCallback((workspace: ReturnType<typeof useWorkspace>) => {
    void revision;
    return workspace.reads.read(workspace.scope, ['messages', ideaId, conversationId, cursor], async signal => {
      const reply = await api.history(conversationId, cursor, signal);
      if (reply.status === 200 && reply.data.items.some(message => message.conversationId !== conversationId)) {
        return { status: 404 };
      }
      return reply;
    });
  }, [api, conversationId, cursor, ideaId, revision]);
  const history = useWorkspaceRead(load);
  const historyUnavailable = history.kind === 'missing';
  useEffect(() => {
    if (!historyUnavailable) return;
    observer.current?.stop();
    controller.clearPendingAttempt();
    setGeneration({ observation: 'idle' });
    setDraft('');
  }, [historyUnavailable, controller]);

  async function act(action: 'send' | 'check') {
    const work = action === 'send' ? controller.send(draft) : controller.check();
    setState(controller.state());
    const result = await work;
    if (!result || !reads.isCurrent(scope)) return;
    setState(result);
    if (action === 'send' && (result === 'accepted' || result === 'unknown')) setDraft('');
    const accepted = result === 'accepted' ? controller.acceptance() : undefined;
    if (accepted) observer.current?.observe(accepted.generationId);
    if (result === 'accepted' || result === 'unknown' || result === 'history-only') reloadHistory();
  }

  const value = generation.value;
  const active = value && !isTerminal(value.status);
  const lastUser = history.kind === 'ready' && !history.data.page.hasMore
    ? history.data.items.findLast(item => item.role === 'USER') : undefined;
  const sendingCommand = generation.command === 'sending';
  const unknownCommand = generation.command === 'unknown';
  const awaitingGeneration = active || generation.observation === 'observing' || generation.observation === 'paused';
  const canSend = history.kind === 'ready' && !awaitingGeneration && !sendingCommand && !unknownCommand && !!draft.trim();
  const canCheck = state === 'unknown' || state === 'checking';
  if (historyUnavailable) return <section aria-label="Messages">{readNotice('missing', reloadHistory)}</section>;
  if (generation.observation === 'blocked') return <section aria-label="Messages">
    <p role="status">The conversation is unavailable. Check status to revalidate access.</p>
    {unknownCommand && !archived
      ? <button type="button" onClick={() => void observer.current?.retry()}>Retry same command</button>
      : <button type="button" onClick={() => observer.current?.observe()}>Check status</button>}
  </section>;
  return <section aria-label="Messages" className={styles['messages']}>
    <h2>Message history</h2>
    <TranscriptPages conversationId={conversationId} history={history} cursors={cursors} changePage={setCursors}
      archived={archived} retry={reloadHistory} />
    <div className={styles['messageStatus']} role="status">
      {state === 'sending' && 'Sending…'}
      {state === 'accepted' && 'Message accepted.'}
      {state === 'unknown' && 'Acceptance is unknown. Check again or review saved messages.'}
      {state === 'checking' && 'Checking whether it was saved…'}
      {state === 'history-only' && 'Acceptance cannot be confirmed from this tab. Review saved messages.'}
      {state === 'rejected' && 'The message was rejected. Review your draft before trying again.'}
      {state === 'quota' && 'Generation capacity is unavailable. Your draft is still here.'}
      {controller.failureRequestId() && <small> Request ID {controller.failureRequestId()}</small>}
    </div>
    {api.generation && <div className={styles['generationActions']}>
      <div role="status">
        {value ? {
          PENDING: 'Generation pending.', RUNNING: 'Generating response…',
          CANCEL_REQUESTED: 'Cancellation requested.', COMPLETED: 'Assistant response ready.',
          FAILED: value.error?.code === 'PROVIDER_OUTCOME_UNKNOWN'
            ? 'Your message is saved. The provider outcome is unknown. This generation cannot be retried.'
            : 'Your message was saved, but the assistant could not finish its response.',
          CANCELLED: 'Generation cancelled.'
        }[value.status] : generation.observation === 'observing' ? 'Checking generation status…' : ''}
        {generation.observation === 'paused' && ' Status observation paused.'}
        {unknownCommand && ' Command outcome is unknown.'}
        {generation.command === 'rejected' && ' The command was rejected.'}
      </div>
      {generation.observation === 'paused' && <button type="button" disabled={sendingCommand}
        onClick={() => observer.current?.observe()}>Check status</button>}
      {(api.generation.cancel || api.generation.regenerate) && !archived && !canCheck && state !== 'sending' && history.kind === 'ready' && <>
        {unknownCommand ? <button type="button" onClick={() => void observer.current?.retry()}>Retry same command</button>
          : api.generation.cancel && active && value.status !== 'CANCEL_REQUESTED' ? <button type="button" disabled={sendingCommand}
            onClick={() => void observer.current?.cancel()}>Stop</button>
            : api.generation.regenerate && !active && lastUser && generation.observation !== 'observing' &&
              <button type="button" disabled={sendingCommand}
                onClick={() => void observer.current?.regenerate(lastUser.id)}>Regenerate</button>}
      </>}
    </div>}
    {canCheck && <button type="button" disabled={state === 'checking'} onClick={() => void act('check')}>Check Again</button>}
    {!archived && !canCheck && state !== 'history-only' && <form className={styles['composer']} onSubmit={event => {
      event.preventDefault();
      if (!canSend) return;
      event.currentTarget.querySelector('textarea')?.focus({ preventScroll: true });
      void act('send');
    }}>
      <label htmlFor="workspace-message">Message</label>
      <textarea id="workspace-message" value={draft} readOnly={state === 'sending' || sendingCommand || unknownCommand}
        onChange={event => setDraft(event.target.value)} required />
      <button className={styles['primary']} type="submit" disabled={!state || state === 'sending' || !canSend}>
        {state === 'sending' ? 'Sending...' : awaitingGeneration ? 'Waiting for response' : 'Send message'}
      </button>
    </form>}
  </section>;
}

function TranscriptPages({ conversationId, history, cursors, changePage, archived, retry }: {
  conversationId: string; history: ReadResult<Page<Message>> | { kind: 'loading' };
  cursors: (string | null)[]; changePage: (cursors: (string | null)[]) => void; archived: boolean; retry: () => void;
}) {
  const page = history.kind === 'ready' ? history.data : undefined;
  const next = page?.page.nextCursor;
  const index = cursors.length - 1;
  const loading = history.kind === 'loading';
  return <>
    {(loading || page) && <Transcript conversationId={conversationId} page={page} pageIndex={index} archived={archived} />}
    {history.kind !== 'ready' && readNotice(history.kind, retry)}
    {(index > 0 || next) && <nav className={styles['actions']} aria-label="Transcript pages">
      {index > 0 && <button type="button" disabled={loading} onClick={() => changePage(cursors.slice(0, -1))}>Older messages</button>}
      {next && <button type="button" onClick={() => changePage([...cursors, next])}>Newer messages</button>}
    </nav>}
  </>;
}
