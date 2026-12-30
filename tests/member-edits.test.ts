import { describe, expect, it } from 'vitest';
import { memberUpdate } from '../src/web/members.js';

describe('editing member sign-in emails', () => {
  it('moves membership, GitHub links, and release roles to the normalized new email', () => {
    expect(
      memberUpdate(
        ['old@example.com', 'dev@example.com'],
        ['old@example.com'],
        { 'old@example.com': 'octocat' },
        { 'old@example.com': ' NEW@Example.com ' },
        7,
      ),
    ).toEqual({
      members: ['new@example.com', 'dev@example.com'],
      releaseManagers: ['new@example.com'],
      memberGithubLogins: { 'new@example.com': 'octocat' },
      version: 7,
    });
  });
  it('rejects collisions between edited and existing emails', () => {
    expect(() =>
      memberUpdate(
        ['old@example.com', 'dev@example.com'],
        [],
        {},
        { 'old@example.com': 'DEV@example.com' },
        1,
      ),
    ).toThrow('different sign-in email');
  });
  it.each(['', 'invalid', 'a@b', 'name with space@example.com'])(
    'rejects an invalid email: %s',
    (email) => {
      expect(() =>
        memberUpdate(
          ['old@example.com'],
          [],
          {},
          { 'old@example.com': email },
          1,
        ),
      ).toThrow('valid sign-in email');
    },
  );
  it('ignores edits and removes roles and GitHub links for deselected members', () => {
    expect(
      memberUpdate(
        ['keep@example.com'],
        ['removed@example.com'],
        { 'removed@example.com': 'removed-login' },
        { 'removed@example.com': '' },
        1,
      ),
    ).toEqual({
      members: ['keep@example.com'],
      releaseManagers: [],
      memberGithubLogins: {},
      version: 1,
    });
  });
  it('keeps a discovered collaborator a normal member unless a release role is explicitly selected', () => {
    expect(
      memberUpdate(
        ['new@example.com'],
        [],
        { 'new@example.com': 'repo-admin' },
        {},
        1,
      ).releaseManagers,
    ).toEqual([]);
  });
});
