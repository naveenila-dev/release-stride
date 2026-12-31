import React, { useState } from 'react';
import type { Board, User } from '../shared/types';

export function HotfixPanel({
  board,
  user,
  busy,
  simulated,
  onAction,
  onReadiness,
  onReassign,
}: {
  board: Board;
  user: User;
  busy: boolean;
  simulated: boolean;
  onAction: (path: string, data: unknown) => Promise<boolean>;
  onReadiness: (path: string) => void;
  onReassign: (id: string) => void;
}) {
  const { pipeline } = board;
  const finalIndex = pipeline.stages.length - 1,
    production = pipeline.stages[finalIndex];
  const manager =
    user.role === 'admin' || !!pipeline.releaseManagers?.includes(user.email);
  const enabled = !!pipeline.hotfixPolicy?.enabled,
    disabled = busy || !pipeline.active;
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const items = board.items.filter((item) => item.hotfix);
  return (
    <section className="panel" aria-label="Hotfix workflow">
      <h2>Hotfixes</h2>
      {simulated && (
        <p className="notice">
          SIMULATED · GitHub branches, reviews, workers and deployment outcomes
          are not verified.
        </p>
      )}
      <p>
        Hotfix work starts from the current <strong>{production.branch}</strong>{' '}
        baseline and opens a PR directly into that final Git stage. Use this
        route only under your team’s incident policy. GitHub reviews/checks and
        environment deployment approvals still apply. A Git merge does not
        establish a successful deployment or acceptance in earlier stages.
      </p>
      <p>
        Route: <strong>{enabled ? 'approved' : 'disabled'}</strong>
        {pipeline.hotfixPolicy && (
          <>
            {' '}
            · {pipeline.hotfixPolicy.approvedBy} ·{' '}
            {pipeline.hotfixPolicy.approvedAt}. Reason:{' '}
            {pipeline.hotfixPolicy.reason}
          </>
        )}
      </p>
      {manager && (
        <details>
          <summary>Review hotfix route policy</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget,
                data = new FormData(form);
              void onAction('/hotfix-policy', {
                enabled: !enabled,
                reason: data.get('reason'),
                version: pipeline.version,
              });
            }}
          >
            <p>
              {enabled
                ? 'Disable new hotfix creation and production merges. Existing backports and recovery remain available.'
                : `Approve the direct route from a numbered work branch into ${production.branch}. Review the target branch’s required PR reviews/checks and deployment gates in GitHub first.`}{' '}
              Policy changes wait for active promotion reservations to finish.
            </p>
            <label>
              Policy reason
              <textarea
                name="reason"
                required
                minLength={10}
                maxLength={500}
                disabled={disabled}
              />
            </label>
            <button className="button" disabled={disabled}>
              {enabled ? 'Disable hotfix route' : 'Approve hotfix route'}
            </button>
          </form>
        </details>
      )}
      {manager && enabled && (
        <details>
          <summary>Create production hotfix</summary>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const form = e.currentTarget,
                data = new FormData(form);
              const ok = await onAction('/hotfixes', {
                requestId,
                key: data.get('key'),
                title: data.get('title'),
                type: 'bug',
                ownerEmail: data.get('ownerEmail'),
                reason: data.get('reason'),
              });
              if (ok) {
                form.reset();
                setRequestId(crypto.randomUUID());
              }
            }}
          >
            <p>
              Record the incident reason and owner before creating a branch. The
              same form can be retried after errors to retrieve the existing
              hotfix. Inspect any failed or creating hotfix before starting a
              replacement.
            </p>
            <label>
              Reference key
              <input
                name="key"
                required
                minLength={2}
                maxLength={30}
                disabled={disabled}
              />
            </label>
            <label>
              Title
              <input
                name="title"
                required
                minLength={3}
                maxLength={140}
                disabled={disabled}
              />
            </label>
            <label>
              Owner
              <select
                name="ownerEmail"
                defaultValue={
                  pipeline.members.includes(user.email)
                    ? user.email
                    : pipeline.members[0]
                }
                disabled={disabled}
                required
              >
                {pipeline.members.map((email) => (
                  <option key={email} value={email}>
                    {email}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Incident reason
              <textarea
                name="reason"
                required
                minLength={10}
                maxLength={1000}
                disabled={disabled}
              />
            </label>
            <button className="button primary" disabled={disabled}>
              Create hotfix branch
            </button>
          </form>
        </details>
      )}
      {!manager && (
        <p>
          A release manager approves the route, creates hotfixes and controls
          merges/backports. Assigned owners push fixes and resolve assigned
          conflicts through the normal conflict workflow.
        </p>
      )}
      {!items.length && <p>No hotfixes recorded.</p>}
      {items.map((item) => {
        const hotfix = item.hotfix!;
        const pending = board.promotions.find(
          (job) =>
            job.itemIds.includes(item.id) &&
            job.status !== 'completed' &&
            job.error !== 'Canceled by administrator.',
        );
        const complete = pipeline.stages.every(
          (_, index) => !!hotfix.appliedStages[String(index)],
        );
        return (
          <article className="profile-details" key={item.id}>
            <h3>
              {item.key}: {item.title}
            </h3>
            <p>
              {item.status.replaceAll('_', ' ')} · {item.ownerEmail} ·{' '}
              <strong>
                {complete
                  ? 'Git propagation recorded at every stage'
                  : 'Propagation incomplete'}
              </strong>
            </p>
            <p>
              Incident: {hotfix.reason}. Requested by {hotfix.requestedBy}.
              Route approved by {hotfix.policyApprovedBy} at{' '}
              {hotfix.policyApprovedAt}.
            </p>
            <p>
              Work branch: <code>{item.branch}</code>
              {item.branchUrl && (
                <>
                  {' '}
                  ·{' '}
                  <a href={item.branchUrl} target="_blank" rel="noreferrer">
                    View branch ↗
                  </a>
                </>
              )}
            </p>
            <p>
              Production baseline:{' '}
              <code>{hotfix.baselineSha ?? 'unconfirmed'}</code>
            </p>
            {item.error && <p role="alert">{item.error}</p>}
            {item.status === 'creating' && (
              <p>
                Creation is unconfirmed. An operator must inspect API invocation
                and GitHub state; an old timestamp does not prove it stopped.
              </p>
            )}
            {item.status === 'in_progress' && (
              <>
                <p>
                  Push changes on this branch to open its production PR.
                  Complete GitHub reviews/checks before merging.
                </p>
                {item.sourcePr && (
                  <a
                    href={`https://github.com/${pipeline.repository}/pull/${item.sourcePr}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Review production PR #{item.sourcePr} ↗
                  </a>
                )}
                <div className="onboarding-actions">
                  {manager && (
                    <button
                      className="button"
                      disabled={disabled || !enabled}
                      onClick={() =>
                        void onAction(`/hotfixes/${item.id}/prepare`, {
                          version: item.version,
                        })
                      }
                    >
                      Prepare production PR
                    </button>
                  )}
                  <button
                    className="button"
                    disabled={busy}
                    onClick={() => onReadiness(`/items/${item.id}/readiness`)}
                  >
                    Check production PR readiness
                  </button>
                </div>
                {manager && (
                  <details>
                    <summary>Review production merge</summary>
                    <p>
                      Merge this hotfix directly into {production.branch}.
                      Required GitHub reviews/checks and deployment approvals
                      remain authoritative. Earlier stages will still need
                      reviewed backports.
                    </p>
                    <button
                      className="button primary"
                      disabled={disabled || !enabled}
                      onClick={() =>
                        void onAction(`/hotfixes/${item.id}/merge`, {
                          version: item.version,
                        })
                      }
                    >
                      Merge hotfix
                    </button>
                  </details>
                )}
              </>
            )}
            {hotfix.productionSha && (
              <>
                <p>
                  Production Git commit: <code>{hotfix.productionSha}</code>.
                  Deployment success remains unverified; use Check deployments
                  in Pipeline details.
                </p>
                <p>
                  Prepare one earlier-stage backport at a time. Each starts at
                  that stage’s current head and cherry-picks only the production
                  hotfix commit. Review/merge or resolve conflicts in
                  Promotions; Worker recovery retains uncertain reservations.
                </p>
                <ul>
                  {pipeline.stages.map((stage, index) => {
                    const applied = hotfix.appliedStages[String(index)];
                    return (
                      <li key={stage.branch}>
                        <strong>
                          {stage.name} ({stage.branch})
                        </strong>
                        :{' '}
                        {applied ? (
                          <>
                            Git merge recorded ·{' '}
                            <a
                              href={`https://github.com/${pipeline.repository}/pull/${applied.prNumber}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              PR #{applied.prNumber}
                            </a>{' '}
                            · <code>{applied.sha}</code>
                          </>
                        ) : pending?.targetIndex === index ? (
                          `Backport ${pending.status.replaceAll('_', ' ')} — use Promotions`
                        ) : (
                          'Awaiting reviewed backport'
                        )}{' '}
                        {manager && !applied && index < finalIndex && (
                          <button
                            className="button"
                            disabled={disabled || !!pending}
                            onClick={() =>
                              void onAction(`/hotfixes/${item.id}/backport`, {
                                targetIndex: index,
                                version: item.version,
                              })
                            }
                          >
                            Prepare backport to {stage.name}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
            {manager && !complete && item.status !== 'discarded' && (
              <button
                className="button"
                disabled={disabled || item.status === 'creating'}
                onClick={() => onReassign(item.id)}
              >
                Reassign hotfix owner
              </button>
            )}
            {manager &&
              ['failed', 'in_progress'].includes(item.status) &&
              !hotfix.productionSha && (
                <details>
                  <summary>Review discard</summary>
                  <p>
                    Close open hotfix PRs only if creation succeeded. Keep the
                    branch and history. Merged work cannot be discarded.
                  </p>
                  <button
                    className="button danger"
                    disabled={disabled}
                    onClick={() =>
                      void onAction(`/hotfixes/${item.id}/discard`, {
                        version: item.version,
                      })
                    }
                  >
                    Discard unmerged hotfix
                  </button>
                </details>
              )}
          </article>
        );
      })}
    </section>
  );
}
