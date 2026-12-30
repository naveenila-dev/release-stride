import React, { useEffect, useState } from 'react';
import type { DeploymentTracking, Stage } from '../shared/types';

function EvidenceLink({
  url,
  children,
}: {
  url: string | null;
  children: React.ReactNode;
}) {
  return url && /^https:\/\//i.test(url) ? (
    <a href={url} target="_blank" rel="noreferrer">
      {children} ↗
    </a>
  ) : (
    <>{children}</>
  );
}

export function DeploymentPanel({
  pipelineId,
  stages,
}: {
  pipelineId: string;
  stages: Stage[];
}) {
  const [index, setIndex] = useState(stages.length - 1),
    [revision, setRevision] = useState(0);
  const [data, setData] = useState<DeploymentTracking | null>(null),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError('');
    setLoading(true);
    fetch(`/api/pipelines/${pipelineId}/deployments/${index}`, {
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok)
          throw new Error(result.error || 'Could not load deployments.');
        if (!controller.signal.aborted) setData(result);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [pipelineId, index, revision]);
  return (
    <section
      className="readiness-panel"
      aria-label="Deployment tracking"
      aria-busy={loading}
    >
      <p>
        Reaching a Git stage does not imply a successful deployment. Inspect the
        recorded outcomes for its exact branch commit.
      </p>
      <label>
        Stage
        <select
          value={index}
          onChange={(event) => setIndex(Number(event.target.value))}
        >
          {stages.map((stage, i) => (
            <option key={stage.branch} value={i}>
              {stage.name} · {stage.branch}
            </option>
          ))}
        </select>
      </label>
      <button
        className="button"
        disabled={loading}
        onClick={() => setRevision((value) => value + 1)}
      >
        Refresh deployments
      </button>
      {loading && <p role="status">Reading GitHub deployment evidence…</p>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {data && <DeploymentSnapshot data={data} />}
    </section>
  );
}

export function DeploymentSnapshot({ data }: { data: DeploymentTracking }) {
  return (
    <>
      {data.simulated && (
        <p className="notice">
          SIMULATED · Example deployment outcomes. No GitHub request was made.
        </p>
      )}
      <p>
        <strong>Git stage reached · {data.branch}</strong>
        <br />
        <small>
          Checked {new Date(data.checkedAt).toLocaleString()} · Commit{' '}
          <EvidenceLink url={data.commitUrl}>
            <code>{data.headSha}</code>
          </EvidenceLink>
        </small>
      </p>
      {data.warnings.map((warning) => (
        <p className="notice" role="status" key={warning}>
          {warning}
        </p>
      ))}
      {data.partial && (
        <p className="notice">
          Partial list: up to 10 deployment attempts and 20 workflow runs
          inspected. Other environments or attempts may be missing; inspect
          GitHub for the full history.
        </p>
      )}
      <h3>Environment deployments</h3>
      <p className="muted">
        Latest inspected attempt per environment for this exact commit. These
        records do not verify which version is currently serving traffic.
        Environments are reported by GitHub and are not assigned to pipeline
        stages.
      </p>
      {!data.deployments.length && (
        <p>
          No deployment evidence shown for this commit. Deployment outcome is
          unknown; configure your delivery system to report GitHub deployments
          and statuses, or inspect any access warning above.
        </p>
      )}
      <ul className="readiness-checks">
        {data.deployments.map((deployment) => (
          <li key={deployment.id}>
            <span
              className={`item-status ${deployment.state === 'deployment_failed' ? 'failed' : deployment.state === 'deploying' ? 'running' : ''}`}
            >
              {deployment.state.replaceAll('_', ' ')}
            </span>
            <span>
              <strong>{deployment.environment}</strong>
              <small>
                {deployment.detail} ·{' '}
                {new Date(deployment.createdAt).toLocaleString()}
              </small>
              <small>
                Commit <code>{deployment.sha}</code>
              </small>
              {deployment.logUrl && (
                <small>
                  <EvidenceLink url={deployment.logUrl}>
                    Deployment logs
                  </EvidenceLink>
                </small>
              )}
              {deployment.environmentUrl && (
                <small>
                  <EvidenceLink url={deployment.environmentUrl}>
                    Open environment
                  </EvidenceLink>
                </small>
              )}
            </span>
          </li>
        ))}
      </ul>
      <h3>Workflow runs</h3>
      <p className="muted">
        Workflow success alone does not establish a successful deployment.
      </p>
      {!data.workflows.length && (
        <p>No workflow runs shown for this branch commit.</p>
      )}
      <ul className="readiness-checks">
        {data.workflows.map((run) => (
          <li key={run.id}>
            <span>
              <EvidenceLink url={run.url}>{run.name}</EvidenceLink>
              <small>
                {run.state.replaceAll('_', ' ')} · Commit <code>{run.sha}</code>
              </small>
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}
