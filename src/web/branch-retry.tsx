import React from 'react';
import type { WorkItem } from '../shared/types';

export function BranchRetryReview({
  item,
  busy,
  simulated,
  onRetry,
}: {
  item: WorkItem;
  busy: boolean;
  simulated: boolean;
  onRetry: (version: number) => void;
}) {
  return (
    <div className="profile-details">
      {simulated && (
        <p className="notice">
          SIMULATED · No GitHub branch is inspected or created.
        </p>
      )}
      <p>
        Retry branch creation for <strong>{item.key}</strong> using{' '}
        <code>{item.branch}</code> from the current first-stage branch?
      </p>
      <p>
        This keeps the same work item, owner and dependencies. GitHub must
        confirm the branch is missing and has no pull request history before
        creation can be retried.
      </p>
      <p>
        If a branch or pull request already exists, ask an installation operator
        to inspect it. An earlier timeout may have hidden successful creation.
        Existing branches are never adopted, reset or deleted by this action.
      </p>
      <p>
        Refresh after an error before retrying. Items still marked creating
        require operator investigation; elapsed time alone does not prove
        creation stopped.
      </p>
      <button
        className="button primary"
        disabled={busy || item.status !== 'failed'}
        onClick={() => onRetry(item.version)}
      >
        Retry branch creation
      </button>
    </div>
  );
}
