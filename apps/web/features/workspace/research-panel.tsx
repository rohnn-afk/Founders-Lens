'use client';

import { useEffect, useRef, useState } from 'react';
import type { ResearchEvidence, ResearchJob, ResearchRequest } from './contracts';
import { useWorkspace } from './workspace-provider';
import { Icon } from './workspace-ui';
import styles from './workspace.module.css';

const statusText: Record<ResearchJob['status'], string> = {
  QUEUED: 'Queued', RUNNING: 'Research in progress', SUCCEEDED: 'Findings ready',
  INSUFFICIENT_EVIDENCE: 'Insufficient evidence', FAILED: 'Research could not finish',
  LIMIT_REACHED: 'Research limit reached', CANCELLED: 'Cancelled'
};
type Intent = { key: string; body: ResearchRequest };
const active = (jobs: ResearchJob[]) => jobs.some(job => job.status === 'QUEUED' || job.status === 'RUNNING');

export function ResearchPanel({ ideaId }: { ideaId: string }) {
  const { api, scope, reads, invalidateSession } = useWorkspace();
  const research = api.research;
  const [question, setQuestion] = useState('');
  const [geography, setGeography] = useState('');
  const [intent, setIntent] = useState<Intent>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [jobCursor, setJobCursor] = useState<string | null>(null);
  const [evidenceCursor, setEvidenceCursor] = useState<string | null>(null);
  const [view, setView] = useState<{ jobs: ResearchJob[]; evidence: ResearchEvidence[];
    nextJobs: string | null; nextEvidence: string | null; paused: boolean }>();
  const [unavailable, setUnavailable] = useState(false);
  const command = useRef<AbortController | null>(null);
  const [selectedJob, setSelectedJob] = useState<string>();
  const requestForm = useRef<HTMLDetailsElement>(null);
  useEffect(() => () => command.current?.abort(), []);

  useEffect(() => {
    if (!research) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([scope.signal, controller.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let observations = 0;
    async function load() {
      try {
        if (!research) return;
        const [jobs, evidence] = await Promise.all([
          research.jobs(ideaId, jobCursor, signal), research.evidence(ideaId, evidenceCursor, signal)
        ]);
        if (signal.aborted || !reads.isCurrent(scope)) return;
        const denied = [jobs.status, evidence.status].find(status => status === 401 || status === 403 || status === 404);
        if (denied) {
          invalidateSession(denied === 401 ? 'signed-out' : denied === 403 ? 'blocked' : 'unavailable');
          return;
        }
        if (jobs.status !== 200 || evidence.status !== 200) throw new Error('Research view unavailable');
        const running = active(jobs.data.items);
        const paused = running && ++observations >= 20;
        setView({ jobs: jobs.data.items, evidence: evidence.data.items,
          nextJobs: jobs.data.page.nextCursor, nextEvidence: evidence.data.page.nextCursor, paused });
        setUnavailable(false);
        if (running && !paused) timer = setTimeout(() => void load(), 2000);
      } catch {
        if (!signal.aborted && reads.isCurrent(scope)) {
          setView(undefined);
          setUnavailable(true);
        }
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [ideaId, research, scope, reads, invalidateSession, refresh, jobCursor, evidenceCursor]);

  async function submit() {
    if (!research || command.current || (!intent && !question.trim())) return;
    const current = intent ?? { key: crypto.randomUUID(), body: {
      question: question.trim(), ...(geography.trim() && { geography: geography.trim() })
    } };
    const controller = new AbortController();
    command.current = controller;
    const signal = AbortSignal.any([scope.signal, controller.signal]);
    setBusy(true);
    setIntent(current);
    setNotice('');
    try {
      const result = await research.submit(ideaId, current.body, current.key, signal);
      if (signal.aborted || !reads.isCurrent(scope)) return;
      if (result.status === 201) {
        const disclosure = requestForm.current;
        if (disclosure) {
          const returnFocus = disclosure.contains(document.activeElement);
          disclosure.open = false;
          if (returnFocus) disclosure.querySelector('summary')?.focus({ preventScroll: true });
        }
        setIntent(undefined);
        setQuestion('');
        setGeography('');
        setNotice('Research request accepted.');
        setJobCursor(null);
        setEvidenceCursor(null);
        setRefresh(value => value + 1);
      } else if (result.status === 401 || result.status === 403 || result.status === 404) {
        invalidateSession(result.status === 401 ? 'signed-out' : result.status === 403 ? 'blocked' : 'unavailable');
      } else if (result.status < 500) {
        setIntent(undefined);
        setNotice(result.status === 429 ? 'Research capacity is currently full. Your question is still here.'
          : 'Research request was rejected. Review your question before trying again.');
      } else setNotice('Acceptance could not be confirmed. Retry the same request.');
    } catch {
      if (!signal.aborted && reads.isCurrent(scope)) setNotice('Acceptance could not be confirmed. Retry the same request.');
    } finally {
      command.current = null;
      if (!signal.aborted && reads.isCurrent(scope)) setBusy(false);
    }
  }

  const selected = view?.jobs.find(job => job.id === selectedJob);
  const evidence = selected ? view?.evidence.filter(entry => entry.researchJobId === selected.id) : view?.evidence;
  return <section aria-label="Research" className={styles['researchPage']}>
    <h1>Research</h1>
    <details ref={requestForm} className={styles['disclosure']}>
    <summary><Icon name="plus" /> New research request</summary>
    <form className={styles['composer']} onSubmit={event => { event.preventDefault(); void submit(); }}>
      <label htmlFor="research-question">Research question</label>
      <textarea id="research-question" value={question} maxLength={1000} required readOnly={Boolean(intent)}
        onChange={event => setQuestion(event.target.value)} />
      <label htmlFor="research-geography">Geographic scope (optional)</label>
      <input id="research-geography" value={geography} maxLength={200} readOnly={Boolean(intent)}
        onChange={event => setGeography(event.target.value)} />
      <button className={styles['primary']} type="submit" disabled={busy || !question.trim()}>
        {busy ? 'Submitting…' : intent ? 'Retry same request' : 'Request research'}
      </button>
    </form>
    </details>
    {notice && <p role="status">{notice}</p>}
    {!view && <p role="status">{unavailable ? 'Research history is unavailable.' : 'Loading research history…'}</p>}
    {view && <div className={styles['researchOverview']} data-detail={Boolean(selected)}>
      <section aria-label="Research requests" className={styles['researchRequests']}>
        <h3>Previous requests</h3>
        {view.jobs.length === 0 ? <p>No research requests yet.</p> : <ul className={styles['selectionList']}>{view.jobs.map(job => <li key={job.id}>
          <button type="button" aria-pressed={selected?.id === job.id} onClick={() => setSelectedJob(job.id)}>
            <strong>{job.question}</strong>
            <span className={styles['recordStatus']} data-status={job.status === 'SUCCEEDED' ? 'COMPLETED' : job.status}>{statusText[job.status]}</span>
          </button>
        </li>)}</ul>}
        {(jobCursor || view.nextJobs) && <nav aria-label="Research history pages">
          {jobCursor && <button type="button" onClick={() => { setView(undefined); setJobCursor(null); }}>Newest requests</button>}
          {view.nextJobs && <button type="button" onClick={() => { setView(undefined); setJobCursor(view.nextJobs); }}>Older requests</button>}
        </nav>}
      </section>
      <section aria-label="Research evidence" className={styles['researchDetail']}>
        {selected && <button type="button" onClick={() => setSelectedJob(undefined)}><Icon name="back" /> All research</button>}
        <h2>{selected?.question ?? 'Evidence'}</h2>
        {selected && <p><span className={styles['recordStatus']} data-status={selected.status === 'SUCCEEDED' ? 'COMPLETED' : selected.status}>{statusText[selected.status]}</span>
          {selected.geography && ' · ' + selected.geography}</p>}
        {selected?.failure === 'PROVIDER_OUTCOME_UNKNOWN' && <p>The outcome could not be confirmed.</p>}
        {!evidence?.length ? <p>No evidence has been committed for this selection.</p> :
          <ul className={styles['records']}>{evidence.map(entry =>
            <li key={entry.id}><Evidence entry={entry} /></li>)}</ul>}
        {(evidenceCursor || view.nextEvidence) && <nav aria-label="Evidence pages">
          {evidenceCursor && <button type="button" onClick={() => { setView(undefined); setEvidenceCursor(null); }}>Newest evidence</button>}
          {view.nextEvidence && <button type="button" onClick={() => { setView(undefined); setEvidenceCursor(view.nextEvidence); }}>Older evidence</button>}
        </nav>}
      </section>
    </div>}
    {(unavailable || view?.paused) && <button type="button" onClick={() => setRefresh(value => value + 1)}>Check research status</button>}
  </section>;
}

function Evidence({ entry }: { entry: ResearchEvidence }) {
  return <article>
    <div className={styles['finding']}>
      <strong>{entry.origin === 'SYNTHETIC' ? 'Synthetic test finding' : 'Finding'}</strong>
      <h3>{entry.finding}</h3>
    </div>
    {entry.origin === 'SYNTHETIC' && <p className={styles['feedback']}>Synthetic evidence · not a verified source</p>}
    {entry.sourceUrl ? <a href={entry.sourceUrl} rel="noreferrer">{entry.sourceTitle ?? 'View source'}</a> :
      entry.sourceTitle ?? (entry.origin !== 'SYNTHETIC' && <p>Source not recorded.</p>)}
    {entry.sourcePublisher && <p>Publisher {entry.sourcePublisher}</p>}
    {entry.sourceObservedAt && <p>Observed {entry.sourceObservedAt.slice(0, 10)}</p>}
    {entry.retrievedAt && <p>Retrieved {entry.retrievedAt.slice(0, 10)}</p>}
    {entry.geography && <p>Scope {entry.geography}</p>}
    {(entry.periodStart || entry.periodEnd) && <p>Period {entry.periodStart ?? 'Unknown'} to {entry.periodEnd ?? 'Unknown'}</p>}
    {entry.limitations && <p>{entry.limitations}</p>}
  </article>;
}
