import React, { useEffect, useState } from 'react';
import type { Onboarding } from '../shared/types';
import { AppInstallationHelp } from './app-installation';
const guide =
  'https://github.com/naveenila-dev/release-stride/blob/main/docs/first-release.md';
const example =
  'https://github.com/naveenila-dev/release-stride/tree/main/examples/first-release';

export function FirstRunChecklist({
  pipelineId,
  onCreatePipeline,
  onCreateItem,
  onPromotions,
}: {
  pipelineId: string;
  onCreatePipeline: () => void;
  onCreateItem: () => void;
  onPromotions: () => void;
}) {
  const [data, setData] = useState<Onboarding | null>(null),
    [error, setError] = useState('');
  const [loading, setLoading] = useState(true),
    [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    setData(null);
    fetch(
      `/api/onboarding${pipelineId ? `?pipelineId=${encodeURIComponent(pipelineId)}` : ''}`,
      { credentials: 'same-origin', signal: controller.signal },
    )
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok)
          throw new Error(
            result.error || 'Could not load the first-run checklist.',
          );
        if (!controller.signal.aborted) setData(result);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [pipelineId, revision]);
  return (
    <section
      className="onboarding"
      aria-label="First-run checklist"
      aria-busy={loading}
    >
      <p>
        Follow your first release using a disposable repository. Refresh this
        read-only checklist after each action.
      </p>
      <div className="onboarding-actions">
        <button
          className="button"
          disabled={loading}
          onClick={() => setRevision((value) => value + 1)}
        >
          Refresh checklist
        </button>
        <a href={guide} target="_blank" rel="noreferrer">
          First release guide ↗
        </a>
        <a href={example} target="_blank" rel="noreferrer">
          Disposable example repository ↗
        </a>
        <a href="/examples/first-release-ci.yml" download>
          Download minimal CI workflow
        </a>
      </div>
      {loading && <p role="status">Loading checklist…</p>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {data && (
        <>
          <ChecklistSnapshot data={data} />
          <div className="onboarding-actions">
            <button className="button" onClick={onCreatePipeline}>
              + New pipeline
            </button>
            <button
              className="button"
              disabled={!data.pipeline?.active}
              onClick={onCreateItem}
            >
              + New work item
            </button>
            <button
              className="button"
              disabled={!data.pipeline}
              onClick={onPromotions}
            >
              Open Promotions
            </button>
          </div>
        </>
      )}
    </section>
  );
}

export function ChecklistSnapshot({ data }: { data: Onboarding }) {
  return (
    <>
      {data.simulated && (
        <p className="notice">
          SIMULATED · Workflow progress uses local demo data. Provider
          configuration remains unverified.
        </p>
      )}
      <p>
        {data.pipeline
          ? `Pipeline: ${data.pipeline.name}`
          : 'No pipeline selected. Close this checklist to select an existing pipeline, or create one below.'}
      </p>
      <p role="status">
        {data.steps.filter((step) => step.complete).length} of{' '}
        {data.steps.length} steps recorded. Configuration presence and stored
        PRs do not verify live provider settings or webhook delivery.
      </p>
      <ol className="onboarding-steps">
        {data.steps.map((step) => (
          <li key={step.id}>
            <h3>
              {step.title}{' '}
              <span className={`item-status ${step.complete ? 'ready' : ''}`}>
                {step.complete ? 'Recorded' : 'To do'}
              </span>
            </h3>
            <p>{step.detail}</p>
            <p>
              <strong>Action effect:</strong>{' '}
              {data.simulated
                ? 'Simulated only in this demo. Live installation: '
                : ''}
              {step.effect}
            </p>
          </li>
        ))}
      </ol>
      <h3>Sign-in setup diagnostics</h3>
      <p>
        Read-only configuration evidence. Present credentials do not prove a
        successful sign-in. One configured provider is sufficient.
      </p>
      <ul>
        {data.signIn.providers.map((provider) => (
          <li key={provider.id}>
            <strong>
              {provider.name}: {provider.state}
            </strong>
            <p>{provider.detail}</p>
          </li>
        ))}
      </ul>
      <p>
        <strong>App origin: {data.signIn.origin.state}</strong>
      </p>
      <p>{data.signIn.origin.detail}</p>
      <ul>
        {data.signIn.guidance.map((detail) => (
          <li key={detail}>{detail}</li>
        ))}
      </ul>
      <h3>Callback URLs for this app origin</h3>
      <p>
        Copy these into provider settings. Registration must be verified
        manually
        {data.simulated
          ? '; these local URLs are for simulation/local development only'
          : ''}
        .
      </p>
      <dl>
        <dt>Google sign-in</dt>
        <dd>
          <code>{data.callbacks.google}</code>
        </dd>
        <dt>GitHub sign-in</dt>
        <dd>
          <code>{data.callbacks.github}</code>
        </dd>
        <dt>GitHub App webhook</dt>
        <dd>
          <code>{data.callbacks.webhook}</code>
        </dd>
      </dl>
      <h3>Verify in GitHub and your sign-in provider</h3>
      <ul>
        {data.manualChecks.map((check) => (
          <li key={check}>{check}</li>
        ))}
      </ul>
      <AppInstallationHelp busy={false} />
    </>
  );
}
