import type { ReactNode } from 'react';
import { Icon } from './icon';

export function Feedback({ tone = 'info', children }: {
  tone?: 'info' | 'loading' | 'success' | 'error'; children: ReactNode;
}) {
  return <div className="auroraFeedback" data-tone={tone} role={tone === 'error' ? 'alert' : 'status'}>
    {tone === 'loading' && <span className="auroraSpinner" aria-hidden="true" />}
    {tone === 'success' && <Icon name="check" />}
    {tone === 'error' && <Icon name="warning" />}
    <div>{children}</div>
  </div>;
}
