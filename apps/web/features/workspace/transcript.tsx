'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { AssistantText } from './assistant-text';
import type { Message, Page } from './contracts';
import { Icon } from './workspace-ui';
import styles from './workspace.module.css';

const nearEnd = (element: HTMLElement) => element.scrollHeight - element.clientHeight - element.scrollTop <= 48;

function restorePosition(key: string) {
  try {
    const value = window.sessionStorage.getItem(key);
    if (value === null) return null;
    const offset = Number(value);
    return Number.isFinite(offset) && offset >= 0 ? offset : null;
  } catch {
    return null;
  }
}

export function Transcript({ conversationId, page, pageIndex, archived, visible }: {
  conversationId: string; page: Page<Message> | undefined; pageIndex: number; archived: boolean; visible: boolean;
}) {
  const element = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<number, { top: number; follow: boolean }>());
  const [canJump, setCanJump] = useState(false);
  // Only a pixel offset for the first page is stored. Text, cursors and identity stay out of storage.
  const key = 'founders-lens.transcript-scroll:' + conversationId;

  function record(scroller: HTMLDivElement) {
    const follow = nearEnd(scroller);
    positions.current.set(pageIndex, { top: scroller.scrollTop, follow });
    setCanJump(!follow);
    if (pageIndex !== 0) return;
    try {
      if (follow && page && !page.page.hasMore) window.sessionStorage.removeItem(key);
      else window.sessionStorage.setItem(key, String(scroller.scrollTop));
    } catch {
      // Scrolling still works when browser storage is unavailable.
    }
  }

  useLayoutEffect(() => {
    const scroller = element.current;
    // Hidden workspace views have no layout and cannot supply a scroll position.
    if (!visible || !scroller || !page) return;
    const previous = positions.current.get(pageIndex);
    const saved = !previous && pageIndex === 0 ? restorePosition(key) : null;
    if (previous) {
      scroller.scrollTop = previous.follow && !page.page.hasMore ? scroller.scrollHeight : previous.top;
    } else {
      scroller.scrollTop = saved ?? (!page.page.hasMore ? scroller.scrollHeight : 0);
    }
    record(scroller);
  }, [key, page, pageIndex, visible]);

  return <>
    <div ref={element} className={styles['transcriptViewport']} role="region" aria-label="Conversation transcript"
      tabIndex={0} aria-busy={!page} onScroll={event => { if (visible && page) record(event.currentTarget); }}>
      {page && (page.items.length ? <ol className={styles['transcript']}>
        {page.items.map(item => <li key={item.id} className={styles['turn']} data-speaker={item.role === 'USER' ? 'founder' : 'assistant'}>
          <div className={styles['speaker']}><span className={styles['speakerIcon']}>{item.role === 'USER' ? <Icon name="user" /> :
            <span className={styles['brandMark']} aria-hidden="true" />}</span>{item.role === 'USER' ? 'You' : "Founder's Lens"}</div>
          {item.role === 'USER' ? <p className={styles['founderText']}>{item.content}</p> :
            <div className={styles['assistantText']}>
              <AssistantText content={item.content} />
              {!!item.assistantContent?.citationRefs.length && <div>
                <p><strong>Evidence references</strong></p>
                <ul>{item.assistantContent.citationRefs.map((ref, index) => <li key={index}>
                  {ref.claimText}{ref.qualification && <p>{ref.qualification}</p>}
                </li>)}</ul>
              </div>}
              {item.assistantContent?.card && <div className={styles['finding']}>
                <p><strong>Suggested experiment</strong></p>
                <p>{item.assistantContent.card.hypothesis}</p>
                <p>{item.assistantContent.card.plan}</p>
                <ul>{item.assistantContent.card.successSignals.map((signal, index) => <li key={index}>{signal}</li>)}</ul>
                <p>{item.assistantContent.card.timebox}</p>
              </div>}
              {item.assistantContent?.nextQuestion && <p>{item.assistantContent.nextQuestion}</p>}
            </div>}
        </li>)}
      </ol> : <div className={styles['empty']}>
        <p>No saved messages.</p>
        {!archived && <p>Start with a decision you are weighing. Try “What should I test before spending money on this idea?”</p>}
      </div>)}
    </div>
    {page && canJump && <button type="button" onClick={() => {
      const scroller = element.current;
      if (!scroller) return;
      scroller.focus({ preventScroll: true });
      scroller.scrollTop = scroller.scrollHeight;
      record(scroller);
    }}>{page.page.hasMore ? 'Jump to end of page' : 'Jump to latest message'}</button>}
  </>;
}
