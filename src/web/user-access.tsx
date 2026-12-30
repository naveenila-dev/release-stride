import React, { useState } from 'react';
import type { UserAccessAction, UserDirectoryEntry } from '../shared/types';

export const accessLabels: Record<UserAccessAction, string> = {
  disable: 'Disable account',
  enable: 'Enable account',
  'revoke-sessions': 'Revoke sessions',
  'revoke-admin': 'Remove administrator role',
};
export type AccessReview = {
  user: UserDirectoryEntry;
  action: UserAccessAction;
};

export function UserAccessReview({
  review,
  busy,
  onConfirm,
  onCancel,
}: {
  review: AccessReview;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <section
      className="access-review"
      aria-label="Review account access change"
    >
      <h4>
        {accessLabels[review.action]}: {review.user.email}
      </h4>
      <p>
        {review.action === 'disable'
          ? 'Blocks this email from app sign-in and invalidates its existing sessions, including when pipeline membership, allowlists or a hosted domain would normally admit it. Saved roles are retained for a later re-enable.'
          : review.action === 'enable'
            ? 'Allows fresh sign-in if this email is still admitted. Saved roles and memberships take effect again. Previously revoked sessions remain invalid.'
            : review.action === 'revoke-admin'
              ? 'Removes the saved organization administrator grant and invalidates existing sessions. Explicit pipeline release-manager assignments still apply after fresh sign-in.'
              : 'Invalidates all existing app sessions for this email across sign-in providers. The user can sign in again if still admitted. Requests already authorized may finish.'}
      </p>
      <p>
        Pipeline memberships, work ownership, GitHub collaborators and
        repository invitations are retained. Use Reassign owner on open work
        cards and review membership and repository access separately when
        offboarding. Cancel and review again if the saved account changes.
      </p>
      <div className="onboarding-actions">
        <button className="button danger" disabled={busy} onClick={onConfirm}>
          Confirm {accessLabels[review.action].toLowerCase()}
        </button>
        <button className="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}

export function UserAccessList({
  users,
  currentEmail,
  busy,
  simulated,
  onGrant,
  onUpdate,
}: {
  users: UserDirectoryEntry[];
  currentEmail: string;
  busy: boolean;
  simulated: boolean;
  onGrant: (email: string) => void;
  onUpdate: (data: {
    email: string;
    action: UserAccessAction;
    version: number;
  }) => Promise<boolean>;
}) {
  const [review, setReview] = useState<AccessReview | null>(null);
  const [feedback, setFeedback] = useState('');
  return (
    <section aria-label="User access management">
      <h3>App accounts and administrators</h3>
      <p className="hint">
        Configured recovery administrators are protected. Disabling an account
        overrides normal app admission. Membership and repository permissions
        are managed separately.
      </p>
      {simulated && (
        <p className="notice">
          SIMULATED · Local demo role cookies bypass OAuth sessions. Account
          disabling is demonstrated; real session invalidation requires a live
          sign-in. Reset a demo scenario to restore demo users.
        </p>
      )}
      {feedback && <p role="status">{feedback}</p>}
      {review && (
        <UserAccessReview
          review={review}
          busy={busy}
          onCancel={() => setReview(null)}
          onConfirm={async () => {
            if (
              await onUpdate({
                email: review.user.email,
                action: review.action,
                version: review.user.version,
              })
            ) {
              setFeedback(
                `${accessLabels[review.action]} completed for ${review.user.email}.`,
              );
              setReview(null);
            }
          }}
        />
      )}
      {users.map((user) => (
        <div className="member-row access-user" key={user.email}>
          <div>
            <strong>{user.name}</strong>
            <small>{user.email}</small>
            <small>
              {user.disabled
                ? user.bootstrapAdmin
                  ? 'Saved disabled flag overridden by recovery configuration · '
                  : 'Disabled · '
                : ''}
              {user.bootstrapAdmin
                ? 'Configured recovery administrator'
                : user.role === 'admin'
                  ? 'Administrator'
                  : 'Developer'}
              {user.pendingSignIn ? ' · Awaiting first sign-in' : ''}
            </small>
          </div>
          {!user.pendingSignIn && (
            <div className="onboarding-actions">
              {user.role !== 'admin' && !user.bootstrapAdmin && (
                <button
                  className="button"
                  disabled={busy || !!review || user.disabled}
                  onClick={() => onGrant(user.email)}
                >
                  Grant admin
                </button>
              )}
              {!user.bootstrapAdmin && user.email !== currentEmail && (
                <>
                  <button
                    className="button"
                    disabled={busy || !!review}
                    onClick={() =>
                      setReview({
                        user,
                        action: user.disabled ? 'enable' : 'disable',
                      })
                    }
                  >
                    {user.disabled ? 'Enable account' : 'Disable account'}
                  </button>
                  {user.role === 'admin' && (
                    <button
                      className="button"
                      disabled={busy || !!review}
                      onClick={() =>
                        setReview({ user, action: 'revoke-admin' })
                      }
                    >
                      Remove administrator role
                    </button>
                  )}
                </>
              )}
              {user.bootstrapAdmin && user.disabled && (
                <button
                  className="button"
                  disabled={busy || !!review}
                  onClick={() => setReview({ user, action: 'enable' })}
                >
                  Enable account
                </button>
              )}
              <button
                className="button"
                disabled={busy || !!review}
                onClick={() => setReview({ user, action: 'revoke-sessions' })}
              >
                Revoke sessions
              </button>
            </div>
          )}
        </div>
      ))}
    </section>
  );
}
