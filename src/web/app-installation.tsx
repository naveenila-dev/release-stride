import React, { useState } from 'react';
import type { AppInstallationGuide } from '../shared/types';

export function AppInstallationInstructions({
  guide,
}: {
  guide: AppInstallationGuide;
}) {
  if (guide.simulated)
    return (
      <p role="status">
        SIMULATED: no live App installation link is available. No GitHub request
        was made.
      </p>
    );
  return (
    <div role="status">
      {guide.installationUrl && (
        <a
          className="button"
          href={guide.installationUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open GitHub App installation
        </a>
      )}
      <p>
        Select the repository owner and only the required repositories in
        GitHub. An organization administrator may need to approve the request.
        For an existing installation, use Configure to update its selected
        repositories.
      </p>
      <p>
        Return here, enter owner/repository and choose Find App installation
        again. Opening this link does not confirm access. GitHub sign-in remains
        separate; keep reviews, checks and branch protections enabled.
      </p>
    </div>
  );
}

export function AppInstallationHelp({ busy }: { busy: boolean }) {
  const [loading, setLoading] = useState(false);
  const [guide, setGuide] = useState<AppInstallationGuide | null>(null);
  const [error, setError] = useState('');
  async function load() {
    setLoading(true);
    setError('');
    setGuide(null);
    try {
      const response = await fetch('/api/github/app-installation');
      const data = await response.json();
      if (!response.ok)
        throw new Error(
          data.error || 'Could not load App installation guidance. Retry.',
        );
      setGuide(data);
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'Could not load App installation guidance. Retry.',
      );
    } finally {
      setLoading(false);
    }
  }
  return (
    <div>
      <button
        type="button"
        className="text-button"
        disabled={busy || loading}
        onClick={load}
      >
        {loading
          ? 'Finding configured App…'
          : 'Need to install or configure repository access?'}
      </button>
      <p className="hint">
        Find the installation page for the configured repository App. Review and
        approve repository access in GitHub.
      </p>
      {error && <p role="alert">{error}</p>}
      {guide && <AppInstallationInstructions guide={guide} />}
    </div>
  );
}
