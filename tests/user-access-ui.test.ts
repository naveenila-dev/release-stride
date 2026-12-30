import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type {
  UserDirectoryEntry,
  UserAccessAction,
} from '../src/shared/types.js';
import { UserAccessList, UserAccessReview } from '../src/web/user-access';

const user: UserDirectoryEntry = {
  id: 'member',
  email: 'member@example.com',
  name: 'Member',
  role: 'admin',
  version: 4,
};
const list = (
  users: UserDirectoryEntry[],
  simulated = false,
  currentEmail = 'other@example.com',
) =>
  renderToStaticMarkup(
    React.createElement(UserAccessList, {
      users,
      simulated,
      currentEmail,
      busy: false,
      onGrant: () => {},
      onUpdate: async () => true,
    }),
  );

it('offers explicit account and session actions while protecting recovery administrators and the current account', () => {
  for (const text of [
    'Disable account',
    'Remove administrator role',
    'Revoke sessions',
  ])
    expect(list([user])).toContain(text);
  for (const users of [[{ ...user, bootstrapAdmin: true }], [user]]) {
    const html = list(users, false, user.email);
    expect(html).not.toContain('Disable account');
    expect(html).not.toContain('Remove administrator role');
    expect(html).toContain('Revoke sessions');
  }
  expect(list([{ ...user, bootstrapAdmin: true }])).not.toContain(
    'Disable account',
  );
});

it('shows disabled and pending accounts separately and prevents granting admin while disabled', () => {
  const disabled = list([{ ...user, role: 'developer', disabled: true }]);
  expect(disabled).toContain('Disabled');
  expect(disabled).toContain('Enable account');
  expect(disabled).toContain('disabled="">Grant admin');
  const pending = list([{ ...user, pendingSignIn: true }]);
  expect(pending).toContain('Awaiting first sign-in');
  expect(pending).not.toContain('Revoke sessions');
});

it.each([
  'disable',
  'enable',
  'revoke-sessions',
  'revoke-admin',
] as UserAccessAction[])(
  'reviews the effects of %s and retained repository access before confirmation',
  (action) => {
    const html = renderToStaticMarkup(
      React.createElement(UserAccessReview, {
        review: { user, action },
        busy: false,
        onConfirm: () => {},
        onCancel: () => {},
      }),
    );
    for (const text of [
      'Review account access change',
      user.email,
      'Confirm',
      'Cancel',
      'GitHub collaborators',
      'work ownership',
      'retained',
      'review again',
    ])
      expect(html).toContain(text);
    if (action === 'enable')
      expect(html).toContain('Previously revoked sessions remain invalid');
    if (action === 'revoke-admin')
      expect(html).toContain('release-manager assignments still apply');
    if (action === 'disable')
      expect(html).toContain('Saved roles are retained');
  },
);

it('labels demo session limitations explicitly', () => {
  const html = list([user], true);
  expect(html).toContain('SIMULATED');
  expect(html).toContain('role cookies bypass OAuth sessions');
  expect(html).toContain('real session invalidation requires a live sign-in');
});
