'use client';

import { useEffect, useRef, useState } from 'react';
import type { Assumption, EvidenceLink, EvidenceRelationship, Experiment, ExperimentDraft, Learning, LearningDraft, Reply, ResearchEvidence } from './contracts';
import { useWorkspace } from './workspace-provider';
import { Icon } from './workspace-ui';
import styles from './workspace.module.css';

type Intent = { key: string; draft: ExperimentDraft };
type Collection = 'assumptions' | 'experiments' | 'evidence' | 'links' | 'learnings';
type Cursors = Record<Collection, string | null>;
type View = { assumptions: Assumption[]; experiments: Experiment[]; evidence: ResearchEvidence[]; links: EvidenceLink[];
  learnings: Learning[]; next: Cursors };
const firstPages: Cursors = { assumptions: null, experiments: null, evidence: null, links: null, learnings: null };
type Edit = { id: string; version: number; title: string; hypothesis: string; method: string };
type LearningEditor = { experiment: Pick<Experiment, 'id' | 'title' | 'hypothesis'>; body: Omit<LearningDraft, 'evidenceIds'>;
  selectedEvidence: Pick<ResearchEvidence, 'id' | 'finding' | 'origin'>[]; key?: string };
const relationships: readonly EvidenceRelationship[] = ['SUPPORTS', 'CHALLENGES', 'INCONCLUSIVE'];
const relationshipLabel: Record<EvidenceRelationship, string> = {
  SUPPORTS: 'Supports', CHALLENGES: 'Challenges', INCONCLUSIVE: 'Inconclusive'
};
const statusLabel = (value: string) => value[0] + value.slice(1).toLowerCase().replaceAll('_', ' ');
const experimentDecisions: Record<string, readonly { status: string; label: string }[]> = {
  SUGGESTED: [{ status: 'PLANNED', label: 'Confirm experiment' }, { status: 'CANCELLED', label: 'Cancel experiment' }],
  PLANNED: [{ status: 'IN_PROGRESS', label: 'Start experiment' }, { status: 'CANCELLED', label: 'Cancel experiment' }],
  IN_PROGRESS: [{ status: 'COMPLETED', label: 'Mark experiment complete' }, { status: 'CANCELLED', label: 'Cancel experiment' }]
};

export function ValidationPanel({ ideaId, section, onLearnings }: {
  ideaId: string; section: 'assumptions' | 'experiments' | 'learnings'; onLearnings(): void;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  const { api, scope, reads, invalidateSession } = useWorkspace();
  const validation = api.validation;
  const research = api.research;
  const [view, setView] = useState<View>();
  const [after, setAfter] = useState(firstPages);
  const [selected, setSelected] = useState('');
  const [evidenceId, setEvidenceId] = useState('');
  const [relationship, setRelationship] = useState<EvidenceRelationship>('SUPPORTS');
  const [statement, setStatement] = useState('');
  const [assumptionEdit, setAssumptionEdit] = useState<Pick<Assumption, 'id' | 'statement' | 'version'>>();
  const [draft, setDraft] = useState<ExperimentDraft>({ title: '', hypothesis: '', method: '', successCriteria: '' });
  const [intent, setIntent] = useState<Intent>();
  const [learningDraft, setLearningDraft] = useState<LearningEditor>();
  const [edit, setEdit] = useState<Edit>();
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const request = useRef<AbortController | null>(null);
  const observation = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    if (!validation || !research) return;
    const controller = new AbortController();
    observation.current = controller;
    const signal = AbortSignal.any([controller.signal, scope.signal]);
    const links = selected ? validation.links(selected, after.links, signal)
      : Promise.resolve({ status: 200 as const, data: { items: [] as EvidenceLink[], page: { nextCursor: null } } });
    void Promise.all([
      validation.assumptions(ideaId, after.assumptions, signal), validation.experiments(ideaId, after.experiments, signal),
      research.evidence(ideaId, after.evidence, signal), links, validation.learnings(ideaId, after.learnings, signal)
    ]).then(([assumptions, experiments, evidence, linked, learnings]) => {
      if (signal.aborted || !reads.isCurrent(scope)) return;
      const denied = [assumptions.status, experiments.status, evidence.status, linked.status, learnings.status].find(status => status === 401 || status === 403);
      if (denied) { invalidateSession(denied === 401 ? 'signed-out' : 'blocked'); return; }
      if (assumptions.status !== 200 || experiments.status !== 200 || evidence.status !== 200 || linked.status !== 200 || learnings.status !== 200) {
        throw new Error('Validation data unavailable');
      }
      setView({ assumptions: assumptions.data.items, experiments: experiments.data.items,
        evidence: evidence.data.items, links: linked.data.items, learnings: learnings.data.items, next: {
          assumptions: assumptions.data.page.nextCursor, experiments: experiments.data.page.nextCursor,
          evidence: evidence.data.page.nextCursor, links: linked.data.page.nextCursor, learnings: learnings.data.page.nextCursor
        } });
      setUnavailable(false);
    }).catch(() => {
      if (!signal.aborted && reads.isCurrent(scope)) { setView(undefined); setUnavailable(true); }
    });
    return () => {
      controller.abort();
      if (observation.current === controller) observation.current = null;
    };
  }, [validation, research, ideaId, reads, scope, selected, revision, after, invalidateSession]);

  async function mutate<T>(run: (signal: AbortSignal) => Promise<Reply<T>>, saved: (data: T) => void,
    rejected?: (status: number) => string | void) {
    if (request.current) return;
    observation.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const signal = AbortSignal.any([controller.signal, scope.signal]);
    setBusy(true);
    setNotice('');
    try {
      const reply = await run(signal);
      if (signal.aborted || !reads.isCurrent(scope)) return;
      if (reply.status === 200 || reply.status === 201) {
        saved(reply.data);
        setNotice('Saved.');
      } else if (reply.status === 401 || reply.status === 403) {
        invalidateSession(reply.status === 401 ? 'signed-out' : 'blocked');
      } else {
        const explanation = rejected?.(reply.status);
        setNotice(explanation ?? (reply.status === 412 ? 'This item changed. Review the saved version before trying again.'
          : reply.status >= 500 ? 'The result could not be confirmed. Check saved records before retrying.'
          : 'The request was rejected. Review the current record and try again.'));
      }
      setRevision(value => value + 1);
    } catch {
      if (!signal.aborted && reads.isCurrent(scope)) {
        setNotice('The result could not be confirmed. Check saved records before retrying.');
        setRevision(value => value + 1);
      }
    } finally {
      request.current = null;
      if (!signal.aborted && reads.isCurrent(scope)) setBusy(false);
    }
  }

  if (!validation || !research) return null;
  const association = view?.assumptions.find(item => item.id === selected);
  const evidence = new Map(view?.evidence.map(item => [item.id, item]));
  const selectAssumption = (id: string) => {
    if (id !== selected) observation.current?.abort();
    setSelected(id);
    setEvidenceId('');
    setAfter(current => current.links ? { ...current, links: null } : current);
  };
  function pageControls(collection: Collection) {
    if (!view || (!after[collection] && !view.next[collection])) return null;
    const show = (cursor: string | null) => {
      observation.current?.abort();
      if (collection === 'evidence') setEvidenceId('');
      setView(undefined);
      setAfter(current => ({ ...current, [collection]: cursor }));
    };
    return <nav aria-label={'Pages for ' + collection}>
      {after[collection] && <button type="button" disabled={busy} onClick={() => show(null)}>Newest {collection}</button>}
      {view.next[collection] && <button type="button" disabled={busy} onClick={() => show(view.next[collection])}>Older {collection}</button>}
    </nav>;
  }
  const create = () => {
    const current = intent ?? { key: crypto.randomUUID(), draft: { title: draft.title, hypothesis: draft.hypothesis,
      method: draft.method, ...(draft.assumptionId && { assumptionId: draft.assumptionId }),
      ...(draft.successCriteria && { successCriteria: draft.successCriteria }) } };
    setIntent(current);
    void mutate(signal => validation.createExperiment(ideaId, current.draft, current.key, signal), () => {
      setIntent(undefined);
      setAfter(current => current.experiments ? { ...current, experiments: null } : current);
      setDraft({ title: '', hypothesis: '', method: '', successCriteria: '' });
    }, status => {
      if (status < 500) setIntent(undefined);
      if (status === 409) {
        setAfter(current => ({ ...current, experiments: null }));
        setDraft({ title: '', hypothesis: '', method: '', successCriteria: '' });
        return 'This request cannot be replayed. Check saved experiments before submitting a new request.';
      }
    });
  };

  const selectedExperiment = view?.experiments.find(item => item.id === selectedId) ?? view?.experiments[0];
  const related = view?.assumptions.find(item => item.id === selectedExperiment?.assumptionId);
  return <section aria-label="Business validation">
    <h1>{section === 'assumptions' ? 'Assumptions' : section === 'experiments' ? 'Experiments' : 'Learnings'}</h1>
    {notice && <p role="status">{notice}</p>}
    {unavailable ? <p role="alert">Saved validation records are unavailable.</p>
      : !view && <p role="status">Loading validation records…</p>}
    <button type="button" disabled={busy} onClick={() => {
      observation.current?.abort();
      setRevision(value => value + 1);
    }}>Refresh validation records</button>
    {view && <>
      <div hidden={section !== 'assumptions'}>
        <details className={styles['disclosure']}>
        <summary>New assumption</summary>
        <form className={styles['composer']} onSubmit={event => {
          event.preventDefault();
          void mutate(signal => validation.createAssumption(ideaId, statement, signal), value => {
            setStatement(''); selectAssumption(value.id);
            setAfter(current => current.assumptions ? { ...current, assumptions: null } : current);
          });
        }}>
          <label htmlFor="validation-assumption">Assumption</label>
          <textarea id="validation-assumption" required maxLength={5000} value={statement} onChange={event => setStatement(event.target.value)} />
          <button className={styles['primary']} disabled={busy || !statement.trim()}>Save proposed assumption</button>
        </form>
        </details>
        {!view.assumptions.length && <p>No assumptions recorded.</p>}
        <ul className={styles['list']}>{view.assumptions.map(item => <li key={item.id}>
          <h3>{item.statement}</h3>
          <p className={styles['recordStatus']}>{statusLabel(item.status)}</p>
          <button type="button" disabled={busy} onClick={() => selectAssumption(item.id)}>Review evidence</button>
          {['PROPOSED', 'ACTIVE', 'REVISED'].includes(item.status) && <button type="button" disabled={busy}
            onClick={() => setAssumptionEdit(item)}>Edit assumption</button>}
          {(item.status === 'PROPOSED' ? ['ACTIVE', 'DISMISSED'] : item.status === 'ACTIVE' ? ['REVISED', 'ARCHIVED']
            : item.status === 'REVISED' ? ['ARCHIVED'] : []).map(status =>
            <button key={status} type="button" disabled={busy} onClick={() => void mutate(
              signal => validation.patchAssumption(ideaId, item.id, item.version, { status }, signal), () => {})}>
              {{ ACTIVE: 'Activate assumption', DISMISSED: 'Dismiss assumption', REVISED: 'Mark revised', ARCHIVED: 'Archive assumption' }[status]}
            </button>)}
        </li>)}</ul>
        {pageControls('assumptions')}
        {assumptionEdit && <form onSubmit={event => {
          event.preventDefault();
          void mutate(signal => validation.patchAssumption(ideaId, assumptionEdit.id, assumptionEdit.version,
            { statement: assumptionEdit.statement }, signal), () => setAssumptionEdit(undefined),
          status => { if (status === 412) setAssumptionEdit(undefined); });
        }}>
          <label>Revised assumption <textarea required maxLength={5000} value={assumptionEdit.statement}
            onChange={event => setAssumptionEdit({ ...assumptionEdit, statement: event.target.value })} /></label>
          <button disabled={busy}>Save assumption edit</button>
          <button type="button" onClick={() => setAssumptionEdit(undefined)}>Discard edit</button>
        </form>}
        {association && <section aria-label="Assumption evidence">
          <h3>Evidence for {association.statement}</h3>
          <form onSubmit={event => {
            event.preventDefault();
            void mutate(signal => validation.attach(association.id, evidenceId, relationship, signal), () => setEvidenceId(''));
          }}>
            <label>Evidence <select required value={evidenceId} onChange={event => setEvidenceId(event.target.value)}>
              <option value="">Select evidence</option>
              {view.evidence.map(item => <option key={item.id} value={item.id}>
                {item.origin === 'SYNTHETIC' ? 'Synthetic test finding · ' : ''}{item.finding}
              </option>)}
            </select></label>
            <label>Relationship <select value={relationship} onChange={event => {
              const next = relationships.find(value => value === event.target.value);
              if (next) setRelationship(next);
            }}>{relationships.map(value => <option key={value} value={value}>{relationshipLabel[value]}</option>)}</select></label>
            <button disabled={busy || !evidenceId}>Associate evidence</button>
          </form>
          {pageControls('evidence')}
          {!view.links.some(item => item.assumptionId === association.id) && <p>No evidence associations recorded.</p>}
          <ul>{view.links.filter(item => item.assumptionId === association.id).map(item => {
            const record = evidence.get(item.evidenceId);
            return <li key={item.evidenceId}>
              {record?.origin === 'SYNTHETIC' && <strong>Synthetic test finding · </strong>}
              <strong className={styles['recordStatus']}>{relationshipLabel[item.relationship]}</strong> · {record?.finding ?? 'Linked evidence is outside this page or unavailable. Check the evidence pages for its finding and origin.'}
              <button type="button" disabled={busy} onClick={() => void mutate(
                signal => validation.detach(association.id, item.evidenceId, signal), () => {})}>Remove association</button>
            </li>;
          })}</ul>
          {pageControls('links')}
        </section>}
      </div>
      <div hidden={section !== 'experiments'}>
        <details className={styles['disclosure']}>
        <summary>Design an experiment</summary>
        <p>After a lost response, retry the same request here. If you leave or reload this view, check saved experiments before submitting again.</p>
        <form className={styles['composer']} onSubmit={event => { event.preventDefault(); create(); }}>
          <label>Assumption for this experiment <select disabled={Boolean(intent)} value={draft.assumptionId ?? ''}
            onChange={event => setDraft({ ...draft, assumptionId: event.target.value })}>
            <option value="">No assumption selected</option>
            {view.assumptions.map(item => <option key={item.id} value={item.id}>{item.statement}</option>)}
          </select></label>
          <label>Experiment title <input required maxLength={200} value={draft.title} readOnly={Boolean(intent)}
            onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
          <label>Hypothesis <textarea required maxLength={5000} value={draft.hypothesis} readOnly={Boolean(intent)}
            onChange={event => setDraft({ ...draft, hypothesis: event.target.value })} /></label>
          <label>Method <textarea required maxLength={5000} value={draft.method} readOnly={Boolean(intent)}
            onChange={event => setDraft({ ...draft, method: event.target.value })} /></label>
          <label>Success criteria (optional) <textarea maxLength={2000} value={draft.successCriteria ?? ''} readOnly={Boolean(intent)}
            onChange={event => setDraft({ ...draft, successCriteria: event.target.value })} /></label>
          <button className={styles['primary']} disabled={busy || !draft.title.trim() || !draft.hypothesis.trim() || !draft.method.trim()}>
            {intent ? 'Retry same experiment request' : 'Save suggested experiment'}</button>
        </form>
        </details>
        {!view.experiments.length && <p>No experiments saved.</p>}
        <div className={styles['researchOverview'] + ' ' + styles['experimentOverview']}>
          <section aria-label="Experiment list">
            <h3>Saved experiments</h3>
            <ul className={styles['selectionList']}>{view.experiments.map(item => <li key={item.id}>
              <button type="button" aria-pressed={selectedExperiment?.id === item.id} onClick={() => setSelectedId(item.id)}>
                <strong>{item.title ?? 'Title not recorded'}</strong>
                <span className={styles['recordStatus']} data-status={item.status}>{statusLabel(item.status)}</span>
              </button>
            </li>)}</ul>
            {pageControls('experiments')}
          </section>
          {selectedExperiment && <section aria-label="Selected experiment">
          {related && <div className={styles['finding']}><strong>Related assumption</strong><p>{related.statement}</p></div>}
          <h2>{selectedExperiment.title ?? 'Title not recorded'}</h2>
          <span className={styles['recordStatus']} data-status={selectedExperiment.status}>{statusLabel(selectedExperiment.status)}</span>
          <dl className={styles['detailFields']}>
            <div><dt><Icon name="target" /> Hypothesis</dt><dd>{selectedExperiment.hypothesis}</dd></div>
            <div><dt><Icon name="flask" /> Method</dt><dd>{selectedExperiment.method ?? 'Unknown'}</dd></div>
            <div><dt><Icon name="target" /> Success criteria</dt><dd>{selectedExperiment.successCriteria ?? 'Not specified'}</dd></div>
          </dl>
          <div className={styles['actions']}>
          {view.learnings.some(learning => learning.experimentId === selectedExperiment.id) && <button type="button"
            className={styles['primary']} onClick={onLearnings}>View learnings</button>}
          <button type="button" disabled={busy || Boolean(learningDraft)} onClick={() =>
            setLearningDraft({ experiment: { id: selectedExperiment.id, title: selectedExperiment.title, hypothesis: selectedExperiment.hypothesis },
              body: { interpretation: '' }, selectedEvidence: [] })}>Record learning</button>
          {selectedExperiment.assumptionId && !related && <p>Related assumption details are unavailable on this page.</p>}
          {selectedExperiment.status !== 'COMPLETED' && selectedExperiment.status !== 'CANCELLED' && <>
            <button type="button" disabled={busy} onClick={() => setEdit({ id: selectedExperiment.id, version: selectedExperiment.version,
              title: selectedExperiment.title ?? '', method: selectedExperiment.method ?? '', hypothesis: selectedExperiment.hypothesis })}>Edit experiment</button>
            {experimentDecisions[selectedExperiment.status]?.map(({ status, label }) =>
              <button key={status} type="button" disabled={busy} onClick={() => void mutate(
                signal => validation.patchExperiment(ideaId, selectedExperiment.id, selectedExperiment.version, { status }, signal), () => {})}>
                {label}
              </button>)}
          </>}
          </div>
          </section>}
        </div>
        {learningDraft && <form className={styles['composer']} onSubmit={event => {
          event.preventDefault();
          const current = { ...learningDraft, key: learningDraft.key ?? crypto.randomUUID() };
          setLearningDraft(current);
          const body = { ...current.body, evidenceIds: current.selectedEvidence.map(item => item.id) };
          void mutate(signal => validation.createLearning(ideaId, current.experiment.id, body, current.key, signal), () => {
            setLearningDraft(undefined);
            setAfter(value => ({ ...value, learnings: null }));
          }, status => {
            if (status === 409) {
              setLearningDraft(undefined);
              setAfter(value => ({ ...value, learnings: null }));
              return 'This request cannot be replayed. Check saved learning before starting a new entry.';
            }
            if (status < 500 && status !== 429 && !learningDraft.key) setLearningDraft(learningDraft);
          });
        }}>
          <h3>Record experiment learning</h3>
          <p>Experiment {learningDraft.experiment.title ?? 'Title not recorded'}</p>
          <p>Hypothesis {learningDraft.experiment.hypothesis}</p>
          <label>Observation (optional) <textarea maxLength={10000} readOnly={Boolean(learningDraft.key)}
            value={learningDraft.body.observation ?? ''} onChange={event =>
              setLearningDraft({ ...learningDraft, body: { ...learningDraft.body, observation: event.target.value || null } })} /></label>
          <label>Interpretation <textarea required maxLength={10000} readOnly={Boolean(learningDraft.key)}
            value={learningDraft.body.interpretation} onChange={event =>
              setLearningDraft({ ...learningDraft, body: { ...learningDraft.body, interpretation: event.target.value } })} /></label>
          <fieldset disabled={Boolean(learningDraft.key) || busy}>
            <legend>Supporting evidence ({learningDraft.selectedEvidence.length} selected)</legend>
            {view.evidence.map(record => {
              const checked = learningDraft.selectedEvidence.some(item => item.id === record.id);
              return <label key={record.id}><input type="checkbox" checked={checked} disabled={!checked && learningDraft.selectedEvidence.length >= 20}
                onChange={() => {
                  const selectedEvidence = checked ? learningDraft.selectedEvidence.filter(item => item.id !== record.id)
                    : [...learningDraft.selectedEvidence, { id: record.id, origin: record.origin, finding: record.finding }];
                  setLearningDraft({ ...learningDraft, selectedEvidence });
                }} />
                {record.origin === 'SYNTHETIC' ? 'Synthetic test finding · ' : ''}{record.finding}</label>;
            })}
          </fieldset>
          {learningDraft.selectedEvidence.length > 0 && <section aria-label="Selected evidence for learning">
            <h4>Selected evidence</h4>
            <ul>{learningDraft.selectedEvidence.map(record => <li key={record.id}>
              {record.origin === 'SYNTHETIC' && 'Synthetic test finding · '}{record.finding}
              <button type="button" disabled={busy || Boolean(learningDraft.key)} onClick={() => {
                const selectedEvidence = learningDraft.selectedEvidence.filter(item => item.id !== record.id);
                setLearningDraft({ ...learningDraft, selectedEvidence });
              }}>Remove from selection</button>
            </li>)}</ul>
          </section>}
          {pageControls('evidence')}
          <button disabled={busy || !learningDraft.body.interpretation.trim()}>{learningDraft.key ? 'Retry same learning request' : 'Save learning'}</button>
          {!learningDraft.key && <button type="button" onClick={() => setLearningDraft(undefined)}>Discard learning draft</button>}
        </form>}
      </div>
      <div hidden={section !== 'learnings'}>
        <h2 id="workspace-saved-learning">Saved learning</h2>
        <p>If a save is uncertain, review saved learning before starting another request. While this form stays open, you can retry the same request.</p>
        {!view.learnings.length && <p>No learning recorded.</p>}
        {view.learnings.map(item => <article className={styles['validationCard']} key={item.id}>
          {item.experimentId && <h4>{view.experiments.find(experiment => experiment.id === item.experimentId)?.title ??
            'Experiment ' + item.experimentId}</h4>}
          <p><strong>Observation</strong> {item.observation ?? 'Unknown'}</p>
          <p><strong>Interpretation</strong> {item.interpretation}</p>
          {item.evidenceIds === null ? <p>Historical evidence linkage is unknown.</p> : item.evidenceIds.length === 0 ?
            <p>No evidence selected.</p> : <ul>{item.evidenceIds.map(id => {
              const record = evidence.get(id);
              return <li key={id}>{record?.origin === 'SYNTHETIC' && 'Synthetic test finding · '}
                {record?.finding ?? 'Linked evidence is outside this page or unavailable.'}</li>;
            })}</ul>}
        </article>)}
        {pageControls('learnings')}
      </div>
      {edit && <form className={styles['composer']} onSubmit={event => {
        event.preventDefault();
        const { id, version, title, hypothesis, method } = edit;
        void mutate(signal => validation.patchExperiment(ideaId, id, version, { title, hypothesis, method }, signal),
          () => setEdit(undefined), status => { if (status === 412) setEdit(undefined); });
      }}>
        <label>Edited title <input required value={edit.title} maxLength={200} onChange={event => setEdit({ ...edit, title: event.target.value })} /></label>
        <label>Edited hypothesis <textarea required value={edit.hypothesis} maxLength={5000}
          onChange={event => setEdit({ ...edit, hypothesis: event.target.value })} /></label>
        <label>Edited method <textarea required value={edit.method} maxLength={5000}
          onChange={event => setEdit({ ...edit, method: event.target.value })} /></label>
        <button disabled={busy}>Save experiment edits</button>
        <button type="button" onClick={() => setEdit(undefined)}>Discard experiment edits</button>
      </form>}
    </>}
  </section>;
}
