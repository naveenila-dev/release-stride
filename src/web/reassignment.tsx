import React, { useEffect, useState } from 'react';
import type { Board, RegisteredUser, WorkItem } from '../shared/types';

export function ReassignmentForm({
  board,
  item,
  busy,
  onSubmit,
}: {
  board: Board;
  item: WorkItem;
  busy: boolean;
  onSubmit: (data: {
    ownerEmail: string;
    reason: string;
    version: number;
  }) => void;
}) {
  // Keep the reviewed owner and version together while the board polls for changes.
  const [snapshot] = useState({
    item,
    pipeline: board.pipeline,
    requests: board.requests.filter(
      (request) => request.itemId === item.id && request.status === 'open',
    ).length,
  });
  const [users, setUsers] = useState<RegisteredUser[]>([]),
    [loading, setLoading] = useState(true);
  const [error, setError] = useState(''),
    [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    fetch(`/api/pipelines/${encodeURIComponent(snapshot.pipeline.id)}/users`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok)
          throw new Error(
            data.error || 'Could not load eligible owners. Retry.',
          );
        if (!controller.signal.aborted) setUsers(data);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [snapshot, revision]);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || loading || error) return;
        const form = new FormData(event.currentTarget);
        onSubmit({
          ownerEmail: String(form.get('ownerEmail')),
          reason: String(form.get('reason')),
          version: snapshot.item.version,
        });
      }}
    >
      <ReassignmentReview
        item={snapshot.item}
        openRequests={snapshot.requests}
      />
      {loading && <p role="status">Loading eligible owners…</p>}
      {error && (
        <p role="alert">
          {error}{' '}
          <button
            type="button"
            disabled={busy || loading}
            onClick={() => setRevision((value) => value + 1)}
          >
            Retry owner lookup
          </button>
        </p>
      )}
      <label>
        New owner
        <select
          name="ownerEmail"
          required
          defaultValue=""
          disabled={busy || loading || !!error}
        >
          <option value="" disabled>
            Select a pipeline member
          </option>
          {snapshot.pipeline.members
            .filter((email) => email !== snapshot.item.ownerEmail)
            .map((email) => {
              const user = users.find((user) => user.email === email);
              return (
                <option key={email} value={email} disabled={user?.disabled}>
                  {email}
                  {user?.disabled
                    ? ' (disabled)'
                    : user?.pendingSignIn || !user
                      ? ' (invited)'
                      : ''}
                </option>
              );
            })}
        </select>
      </label>
      <label>
        Reason
        <textarea
          name="reason"
          required
          minLength={5}
          maxLength={500}
          disabled={busy}
          placeholder="Explain the handoff for the activity history"
        />
      </label>
      <button className="button primary" disabled={busy || loading || !!error}>
        {busy ? 'Reassigning…' : 'Reassign work item'}
      </button>
    </form>
  );
}

export function ReassignmentReview({
  item,
  openRequests,
}: {
  item: WorkItem;
  openRequests: number;
}) {
  return (
    <div>
      <p>
        Reassign {item.key} from <strong>{item.ownerEmail}</strong> to another
        enabled pipeline member. {openRequests} open conflict request(s) will
        move to the new owner.
      </p>
      <p>
        The branch, PRs, commit groups and stage progress are retained. This
        changes app ownership; arrange GitHub repository access separately in
        Manage members. The previous owner retains any existing pipeline
        membership and repository access.
      </p>
      <p className="hint">
        The reason is recorded in Activity history. If work or access changes
        while this form is open, close and reopen it to review again. Active
        workers must finish or be recovered first.
      </p>
    </div>
  );
}
