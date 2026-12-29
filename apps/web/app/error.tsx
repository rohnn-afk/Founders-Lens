'use client';

import { EntryState } from './entry-state';

export default function EntryError({ error, reset }: {
  error: Error & { digest?: string }; reset: () => void;
}) {
  return <EntryState title="Page unavailable" detail={<>
    Something interrupted this page. Try loading it again.
    {error.digest && <div>Support reference <code>{error.digest}</code></div>}
  </>} tone="error">
    <button className="auroraAction" type="button" onClick={reset}>Try again</button>
  </EntryState>;
}
