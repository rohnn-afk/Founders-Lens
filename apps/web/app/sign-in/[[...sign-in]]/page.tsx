import { SignIn } from '@clerk/nextjs';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { publicDemo } from '../../../app-mode';
import { Feedback } from '../../../features/aurora/feedback';
import { EntryShell } from '../../entry-shell';
import styles from '../../entry.module.css';

export const metadata = { title: "Sign in | Founder's Lens" };

function SignInLoading() {
  return <Feedback tone="loading">Loading secure sign-in…</Feedback>;
}

export default function SignInPage() {
  if (publicDemo) notFound();
  const clerkConfigured = Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) && !!process.env.CLERK_SECRET_KEY;
  return <EntryShell>
    <main className={styles.auth}>
      <section className={styles.authIntro} aria-labelledby="sign-in-title">
        <h1 id="sign-in-title">Sign in to Founder&apos;s Lens</h1>
        <p>Return to your ideas, conversations, and learning. Use the account associated with your workspace.</p>
      </section>
      <section className={styles.authPanel} aria-label="Account sign-in">
        {clerkConfigured ? <Suspense fallback={<SignInLoading />}>
          <SignIn routing="path" path="/sign-in" forceRedirectUrl="/app" signUpForceRedirectUrl="/app"
            fallback={<SignInLoading />} appearance={{
              variables: {
                colorPrimary: 'var(--workspace-accent)', colorForeground: 'var(--workspace-text)',
                colorMutedForeground: 'var(--workspace-muted)', colorBackground: 'var(--workspace-surface)',
                colorDanger: 'var(--workspace-error)', fontFamily: 'Manrope, system-ui, sans-serif',
                borderRadius: '0.75rem'
              }
            }} />
        </Suspense> : <Feedback tone="error">Sign-in is unavailable until Clerk is configured.</Feedback>}
      </section>
    </main>
  </EntryShell>;
}
