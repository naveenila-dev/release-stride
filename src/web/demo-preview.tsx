import React, { useState } from 'react';

export function DemoNotice({ preview }: { preview?: boolean }) {
  return (
    <span>
      {preview
        ? 'PREVIEW SIMULATION · GitHub and AWS actions are simulated. Use invented data only. Your browser session is isolated and expires after 30 minutes.'
        : 'LOCAL DEMO · GitHub and AWS actions are simulated. Data is local and resets on restart or scenario load.'}
    </span>
  );
}

export function PreviewReset() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  return (
    <div>
      <button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError('');
          try {
            const response = await fetch('/api/preview/reset', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: '{}',
            });
            if (!response.ok && response.status !== 409)
              throw new Error('Could not reset the preview. Reload and retry.');
            window.location.assign('/');
          } catch {
            setError('Could not reset the preview. Reload and retry.');
            setBusy(false);
          }
        }}
      >
        {busy ? 'Resetting preview…' : 'Start fresh preview'}
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
