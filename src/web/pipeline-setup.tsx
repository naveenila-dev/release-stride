import React, { useState } from 'react';
import type { RepositorySetupPreview, Stage } from '../shared/types';
import { AppInstallationHelp } from './app-installation';

export function PipelineForm({
  onSubmit,
  busy,
}: {
  onSubmit: (data: unknown) => void;
  busy: boolean;
}) {
  const [stages, setStages] = useState<Stage[]>([
    { name: 'Integration', branch: 'integration' },
    { name: 'UAT', branch: 'uat' },
    { name: 'Staging', branch: 'staging' },
    { name: 'Production', branch: 'main' },
  ]);
  const [repository, setRepository] = useState('');
  const [installationId, setInstallationId] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [preview, setPreview] = useState<RepositorySetupPreview | null>(null);
  const [previewError, setPreviewError] = useState('');
  const setupBusy = busy || lookingUp || checking;
  const repositoryEntered = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(
    repository,
  );
  const installationNumber = Number(installationId);

  function clearPreview() {
    setPreview(null);
    setPreviewError('');
  }
  function updateStages(next: Stage[]) {
    setStages(next);
    clearPreview();
  }

  async function lookup() {
    clearPreview();
    setLookingUp(true);
    setError('');
    setNotice('');
    setInstallationId('');
    try {
      const response = await fetch('/api/github/installation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repository }),
      });
      const data = await response.json();
      if (!response.ok)
        throw new Error(data.error || 'Installation lookup failed. Retry.');
      setInstallationId(String(data.installationId));
      setNotice(
        data.simulated
          ? 'SIMULATED: example installation ID only. No GitHub request was made.'
          : 'Installation found for this repository. Pipeline creation will check repository settings and stage branches.',
      );
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'Installation lookup failed. Retry.',
      );
    } finally {
      setLookingUp(false);
    }
  }
  async function checkRepository() {
    setChecking(true);
    clearPreview();
    try {
      const response = await fetch('/api/pipelines/preflight', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repository,
          installationId: installationNumber,
          stages,
        }),
      });
      const data = await response.json();
      if (!response.ok)
        throw new Error(
          data.error || 'Could not check repository and stages. Retry.',
        );
      setPreview(data);
    } catch (error) {
      setPreviewError(
        error instanceof Error
          ? error.message
          : 'Could not check repository and stages. Retry.',
      );
    } finally {
      setChecking(false);
    }
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (setupBusy) return;
        const f = new FormData(e.currentTarget);
        onSubmit({
          name: f.get('name'),
          repository: f.get('repository'),
          installationId: Number(f.get('installationId')),
          members: String(f.get('members'))
            .split(/[\s,;]+/)
            .filter(Boolean),
          stages,
        });
      }}
    >
      <p>
        Connect a GitHub App installation and define your ordered stages.
        Missing stage branches are created automatically from the next stage in
        this order. The final branch must already exist.
      </p>
      <label>
        Pipeline name
        <input
          name="name"
          required
          minLength={2}
          maxLength={80}
          placeholder="Customer platform"
        />
      </label>
      <div className="form-grid">
        <label>
          GitHub repository
          <input
            name="repository"
            value={repository}
            disabled={setupBusy}
            onChange={(e) => {
              setRepository(e.target.value);
              setInstallationId('');
              setNotice('');
              setError('');
              clearPreview();
            }}
            required
            placeholder="owner/repository"
            pattern="[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+"
          />
        </label>
        <label>
          App installation ID
          <input
            name="installationId"
            value={installationId}
            disabled={setupBusy}
            onChange={(e) => {
              setInstallationId(e.target.value);
              setNotice('');
              setError('');
              clearPreview();
            }}
            type="number"
            min="1"
            required
            placeholder="12345678"
          />
        </label>
      </div>
      <button
        type="button"
        className="button"
        disabled={setupBusy || !repositoryEntered}
        onClick={lookup}
      >
        {lookingUp ? 'Finding installation…' : 'Find App installation'}
      </button>
      <p className="hint">
        Enter owner/repository, then find the configured GitHub App
        installation, or enter its ID manually. This lookup only reads GitHub;
        it does not install the App or change repository access. GitHub sign-in
        is separate.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <AppInstallationHelp busy={setupBusy} />
      <label>
        Member emails
        <textarea
          name="members"
          required
          placeholder="developer@company.com, colleague@company.com"
        />
      </label>
      <p className="hint">
        Existing repository collaborators will appear in Manage members after
        creation. These emails grant sign-in access immediately after the
        pipeline is created. Members must use the same verified email in Google
        or GitHub.
      </p>
      <label>Stages · in promotion order</label>
      {stages.map((s, i) => (
        <div className="stage-inputs" key={i}>
          <span>{i + 1}</span>
          <input
            aria-label={`Stage ${i + 1} name`}
            required
            disabled={setupBusy}
            value={s.name}
            onChange={(e) =>
              updateStages(
                stages.map((v, n) =>
                  n === i ? { ...v, name: e.target.value } : v,
                ),
              )
            }
          />
          <input
            aria-label={`Stage ${i + 1} branch`}
            required
            disabled={setupBusy}
            value={s.branch}
            onChange={(e) =>
              updateStages(
                stages.map((v, n) =>
                  n === i ? { ...v, branch: e.target.value } : v,
                ),
              )
            }
          />
          <button
            type="button"
            title="Remove stage"
            disabled={setupBusy || stages.length <= 2}
            onClick={() => updateStages(stages.filter((_, n) => n !== i))}
          >
            ×
          </button>
        </div>
      ))}
      <button
        className="text-button"
        type="button"
        disabled={setupBusy || stages.length >= 8}
        onClick={() => updateStages([...stages, { name: '', branch: '' }])}
      >
        + Add stage
      </button>
      <p className="hint">
        Use squash merging only. Stages are fixed after creation in this first
        version.
      </p>
      <div className="onboarding-actions">
        <button
          type="button"
          className="button"
          disabled={
            setupBusy ||
            !repositoryEntered ||
            !Number.isSafeInteger(installationNumber) ||
            installationNumber < 1 ||
            stages.some((stage) => !stage.name.trim() || !stage.branch.trim())
          }
          onClick={checkRepository}
        >
          Check repository and stages
        </button>
        <button disabled={setupBusy} className="button primary">
          {busy ? 'Preparing stage branches…' : 'Create pipeline'}
        </button>
      </div>
      <p className="hint">
        Optional read-only check of squash-only settings and the stage branch
        plan.
      </p>
      {checking && <p role="status">Checking repository and stages…</p>}
      {previewError && (
        <p className="form-error" role="alert">
          {previewError}
        </p>
      )}
      {preview && <RepositorySetupResult preview={preview} />}
    </form>
  );
}

export function RepositorySetupResult({
  preview,
}: {
  preview: RepositorySetupPreview;
}) {
  return (
    <>
      <p role="status">
        {preview.simulated
          ? 'SIMULATED · Example branch plan assumes the final branch exists. No GitHub request was made.'
          : 'Repository read access and squash-only settings verified. Review the branch plan before creating the pipeline.'}
      </p>
      <ul>
        {preview.branches.map(({ branch, sourceBranch }) => (
          <li key={branch}>
            <code>{branch}</code> ·{' '}
            {sourceBranch ? (
              <>
                Create from <code>{sourceBranch}</code>
              </>
            ) : (
              'Keep existing branch'
            )}
          </li>
        ))}
      </ul>
      {!preview.simulated && (
        <p className="hint">
          Creation checks GitHub again. Verify branch creation permissions,
          reviews and required checks in GitHub.
        </p>
      )}
    </>
  );
}
