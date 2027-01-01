// Workspace route boundary. A verified Clerk session can reach the shell.
import { auth } from '@clerk/nextjs/server';
import { notFound, redirect } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense, type ReactNode } from 'react';
import { publicDemo } from '../../app-mode';
import { EntryState } from '../entry-state';
import { LocalWorkspace } from '../../features/workspace/workspace-session';

async function SignedInShell({ children }: { children: ReactNode }) {
  let signedIn: boolean;
  try {
    const { userId, sessionId } = await auth({ treatPendingAsSignedOut: true });
    signedIn = Boolean(userId && sessionId);
  } catch {
    const reference = crypto.randomUUID();
    console.error(JSON.stringify({ event: 'workspace_session_check_failed', reference }));
    return <EntryState title="Unable to verify your session" tone="error"
      detail={<>Try opening the workspace again. Support reference <code>{reference}</code></>} />;
  }
  if (!signedIn) redirect('/sign-in');

  // A Clerk session grants access to this shell. Private workspace access
  // requires the separate Express identity, suppression and admission gates.
  return <LocalWorkspace>{children}</LocalWorkspace>;
}

export default async function WorkspaceLayout({ children }: { children: ReactNode }) {
  if (publicDemo) notFound();
  // The standalone image receives the Clerk secret only at process startup.
  // Never prerender a workspace response using the build environment.
  await connection();
  if (!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || !process.env.CLERK_SECRET_KEY) {
    return <EntryState title="Workspace unavailable" tone="error" detail="Workspace sign-in is unavailable. Reload to try again." />;
  }
  return (
    <Suspense fallback={<EntryState title="Opening your workspace" tone="loading" detail="Checking your session…" />}>
      <SignedInShell>{children}</SignedInShell>
    </Suspense>
  );
}
