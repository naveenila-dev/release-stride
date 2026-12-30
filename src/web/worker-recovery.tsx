import React, { useEffect, useState } from 'react';
import type { Promotion, WorkerRecovery } from '../shared/types';
export function WorkerRecoveryPanel({
  pipelineId,
  promotions = [],
  onRecovered,
}: {
  pipelineId: string;
  promotions?: Promotion[];
  onRecovered: () => Promise<void>;
}) {
  const active = promotions.filter(
    (job) =>
      job.status !== 'completed' && job.error !== 'Canceled by administrator.',
  );
  const [promotionId, setPromotionId] = useState('');
  const selectedId = active.some((job) => job.id === promotionId)
    ? promotionId
    : (active[0]?.id ?? '');
  const [data, setData] = useState<WorkerRecovery | null>(null),
    [error, setError] = useState('');
  const [loading, setLoading] = useState(true),
    [acting, setActing] = useState(false),
    [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setData(null);
    setError('');
    const query = selectedId
      ? `?promotionId=${encodeURIComponent(selectedId)}`
      : '';
    fetch(
      `/api/pipelines/${encodeURIComponent(pipelineId)}/worker-recovery${query}`,
      {
        credentials: 'same-origin',
        signal: controller.signal,
      },
    )
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok)
          throw new Error(result.error || 'Could not load worker recovery.');
        if (!controller.signal.aborted) setData(result);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [pipelineId, selectedId, revision]);
  async function recover(action: 'cancel' | 'reconcile') {
    if (!data?.promotion || (selectedId && data.promotion.id !== selectedId))
      return;
    setActing(true);
    setError('');
    try {
      const response = await fetch(
        `/api/pipelines/${encodeURIComponent(pipelineId)}/promotions/${encodeURIComponent(data.promotion.id)}/${action}`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        },
      );
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || 'Recovery action failed.');
      await onRecovered();
      setRevision((value) => value + 1);
    } catch (error: any) {
      setError(error.message);
      setData(null);
    } finally {
      setActing(false);
    }
  }
  return (
    <section
      className="worker-recovery"
      aria-label="Worker recovery"
      aria-busy={loading || acting}
    >
      <p>
        Inspect the work item reservations before recovering an interrupted
        promotion. This snapshot does not stop workers or release locks.
      </p>
      {active.length > 0 && (
        <label>
          Promotion to inspect
          <select
            value={selectedId}
            disabled={acting}
            onChange={(event) => setPromotionId(event.target.value)}
          >
            {active.map((job) => (
              <option key={job.id} value={job.id}>
                {job.branch} · {job.status.replaceAll('_', ' ')}
              </option>
            ))}
          </select>
        </label>
      )}
      <button
        className="button"
        disabled={loading || acting}
        onClick={() => setRevision((value) => value + 1)}
      >
        Refresh worker status
      </button>
      {loading && <p role="status">Checking the lock and worker…</p>}
      {error && (
        <p className="form-error" role="alert">
          {error} Refresh worker status before retrying.
        </p>
      )}
      {data && (
        <>
          <WorkerRecoverySnapshot data={data} />
          <div className="onboarding-actions">
            <button
              className="button"
              disabled={acting || !data.canReconcile}
              onClick={() => recover('reconcile')}
            >
              Reconcile worker
            </button>
            <button
              className="button danger"
              disabled={acting || !data.canCancel}
              onClick={() => recover('cancel')}
            >
              Cancel promotion
            </button>
          </div>
        </>
      )}
    </section>
  );
}
export function WorkerRecoverySnapshot({ data }: { data: WorkerRecovery }) {
  return (
    <>
      {data.simulated && (
        <p className="notice">
          SIMULATED · Local demo reservation and worker state. No AWS request
          was made.
        </p>
      )}
      <dl>
        <dt>Reservation owner (promotion ID)</dt>
        <dd>
          <code>{data.lockOwner ?? 'No reservation held'}</code>
        </dd>
        <dt>Promotion state</dt>
        <dd>
          {data.promotion?.status.replaceAll('_', ' ') ??
            'No matching promotion'}
        </dd>
        {data.promotion && (
          <>
            <dt>Requested by</dt>
            <dd>{data.promotion.requestedBy}</dd>
            <dt>Created</dt>
            <dd>{data.promotion.createdAt}</dd>
          </>
        )}
        <dt>Last app progress</dt>
        <dd>
          {data.promotion?.lastProgressAt ??
            'Not recorded by this worker version'}
          {data.promotion?.progress && <p>{data.promotion.progress}</p>}
        </dd>
        <dt>Worker state</dt>
        <dd>
          {data.worker.state}
          {data.worker.phase ? ` · ${data.worker.phase}` : ''}
        </dd>
        <dt>Termination</dt>
        <dd>
          {data.worker.terminal
            ? 'Confirmed for this snapshot'
            : 'Unconfirmed; reservations must be retained'}
        </dd>
        <dt>Build ID</dt>
        <dd>
          <code>{data.worker.buildId ?? 'Unavailable'}</code>
        </dd>
        {data.worker.lastUpdateAt && (
          <>
            <dt>Last CodeBuild phase update</dt>
            <dd>{data.worker.lastUpdateAt}</dd>
          </>
        )}
        {data.worker.startedAt && (
          <>
            <dt>Build started</dt>
            <dd>{data.worker.startedAt}</dd>
          </>
        )}
        {data.worker.endedAt && (
          <>
            <dt>Build ended</dt>
            <dd>{data.worker.endedAt}</dd>
          </>
        )}
      </dl>
      {data.worker.logsUrl &&
        /^https:\/\/(?:[a-z0-9-]+\.)?console\.aws\.amazon\.com(?:\.cn)?\/cloudwatch\//.test(
          data.worker.logsUrl,
        ) && (
          <p>
            <a href={data.worker.logsUrl} target="_blank" rel="noreferrer">
              Open CloudWatch build logs ↗
            </a>{' '}
            (requires your AWS console access)
          </p>
        )}
      <ul>
        {data.guidance.map((message) => (
          <li key={message}>{message}</li>
        ))}
      </ul>
      <p>
        Cancel checks for merged PRs, closes unmerged promotion PRs, resolves
        open requests, and releases only its selected work items. Reconcile
        worker records failure and retains its reservations.
      </p>
      <p>
        <a
          href="https://github.com/naveenila-dev/release-stride/blob/main/docs/aws-deployment.md#troubleshooting-and-worker-recovery"
          target="_blank"
          rel="noreferrer"
        >
          Recovery helper and operational guide ↗
        </a>
      </p>
    </>
  );
}
