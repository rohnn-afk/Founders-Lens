import Link from 'next/link';
import { publicDemo } from '../app-mode';
import { Icon } from '../features/aurora/icon';
import { Demo, demoMetadata } from './demo';
import { EntryLinkStatus } from './entry-link-status';
import { EntryShell } from './entry-shell';
import styles from './entry.module.css';

export function generateMetadata() {
  return publicDemo ? demoMetadata() : {};
}

const workflow = [
  { icon: 'chat', title: 'Think through a decision', detail: 'Keep the conversation with the idea it belongs to.' },
  { icon: 'target', title: 'Test an assumption', detail: 'Connect what you believe to the evidence you have.' },
  { icon: 'book', title: 'Capture what you learn', detail: 'Record observations and revisit the decisions they inform.' }
] as const;

export default function Home() {
  if (publicDemo) return <Demo />;
  return <EntryShell home>
    <main className={styles.landing}>
      <section className={styles.intro} aria-labelledby="landing-title">
        <h1 id="landing-title">Turn founder questions into clear next steps.</h1>
        <p>One private workspace for thinking through ideas, testing assumptions, and keeping track of what you learn.</p>
        <Link className="auroraAction" href="/app" prefetch={false}><Icon name="arrow" /><EntryLinkStatus />Open workspace</Link>
      </section>
      <section className={styles.workflow} aria-label="How Founder’s Lens works">
        <ol>
          {workflow.map(step => <li key={step.icon}>
            <span className={styles.stepIcon}><Icon name={step.icon} /></span>
            <div><h2>{step.title}</h2><p>{step.detail}</p></div>
          </li>)}
        </ol>
      </section>
    </main>
  </EntryShell>;
}
