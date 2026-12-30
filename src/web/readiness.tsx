import React, { useEffect, useState } from 'react';
import type { PromotionReadiness } from '../shared/types';

export function ReadinessPanel({ endpoint }: { endpoint: string }) {
  const [data, setData] = useState<PromotionReadiness | null>(null);
  const [error, setError] = useState(''),
    [loading, setLoading] = useState(true),
    [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setData(null);
    setError('');
    fetch(`/api${endpoint}`, {
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok)
          throw new Error(result.error || 'Could not load readiness.');
        if (!controller.signal.aborted) setData(result);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [endpoint, revision]);
  return (
    <section
      className="readiness-panel"
      aria-label="Promotion readiness"
      aria-busy={loading}
    >
      <p>
        GitHub reviews and repository rules remain authoritative. This snapshot
        does not guarantee that a merge will succeed.
      </p>
      <button
        className="button"
        disabled={loading}
        onClick={() => setRevision((value) => value + 1)}
      >
        Refresh readiness
      </button>
      {loading && <p role="status">Checking GitHub readiness…</p>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {data && <ReadinessSnapshot data={data} />}
    </section>
  );
}

export function ReadinessSnapshot({ data }: { data: PromotionReadiness }) {
  return (
    <>
      {data.simulated && (
        <p className="notice">
          SIMULATED · Example reviews and checks. No GitHub request was made.
        </p>
      )}
      <p>
        {data.prUrl ? (
          <a href={data.prUrl} target="_blank" rel="noreferrer">
            Open PR #{data.prNumber} in GitHub ↗
          </a>
        ) : (
          `Example PR #${data.prNumber}`
        )}
        <br />
        <small>
          Checked {new Date(data.checkedAt).toLocaleString()} · Commit{' '}
          <code>{data.headSha}</code>
        </small>
      </p>
      <dl>
        <dt>Pull request</dt>
        <dd>{data.state.toLowerCase()}</dd>
        <dt>Reviews</dt>
        <dd>
          {data.reviewDecision?.replaceAll('_', ' ').toLowerCase() ||
            'No review decision reported by GitHub'}
        </dd>
        <dt>Merge state</dt>
        <dd>{data.mergeState.replaceAll('_', ' ').toLowerCase()}</dd>
      </dl>
      <h3>Next steps</h3>
      {data.actions.length ? (
        <ul>
          {data.actions.map((action) => (
            <li key={action}>{action}</li>
          ))}
        </ul>
      ) : (
        <p>
          No blockers reported in this snapshot. Review the GitHub PR, then use
          Promote when ready.
        </p>
      )}
      <h3>Checks {data.checksTruncated ? '(partial list)' : ''}</h3>
      <p className="muted">
        Includes optional checks. GitHub determines which checks are required.
      </p>
      {!data.checks.length && (
        <p>
          No checks reported for this commit. GitHub may still require checks
          that have not started.
        </p>
      )}
      <ul className="readiness-checks">
        {data.checks.map((check, index) => (
          <li key={index}>
            <span
              className={`item-status ${check.state === 'failed' ? 'failed' : check.state === 'pending' ? 'running' : ''}`}
            >
              {check.state}
            </span>
            <span>
              {check.url && /^https:\/\//i.test(check.url) ? (
                <a href={check.url} target="_blank" rel="noreferrer">
                  {check.name} ↗
                </a>
              ) : (
                check.name
              )}
              <small>{check.detail.replaceAll('_', ' ').toLowerCase()}</small>
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}
