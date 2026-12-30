import { z } from 'zod';
import type {
  RegisteredUser,
  User,
  UserAccessAction,
} from '../shared/types.js';
import { config } from './config.js';
import { AppError, requireAdmin } from './domain.js';
import { get, save } from './store.js';

export const userAccessSchema = z.object({
  email: z.email().transform((value) => value.toLowerCase()),
  action: z.enum(['disable', 'enable', 'revoke-sessions', 'revoke-admin']),
  version: z.number().int().positive(),
});

export async function updateUserAccess(
  actor: User,
  data: { email: string; action: UserAccessAction; version: number },
) {
  requireAdmin(actor);
  const c = await config();
  const existing = await get<RegisteredUser>('ORG', `USER#${data.email}`);
  if (!existing)
    throw new AppError(
      404,
      'User has not signed in yet. Remove unused invitations from pipeline membership or installation configuration.',
    );
  if (existing.version !== data.version)
    throw new AppError(
      409,
      'User access changed. Refresh the directory and review the action again.',
    );
  if (['disable', 'revoke-admin'].includes(data.action)) {
    if (c.adminEmails.includes(data.email))
      throw new AppError(
        409,
        'Configured recovery administrators cannot be disabled or demoted here. An installation operator must update adminEmails in Secrets Manager while preserving another recovery administrator.',
      );
    if (data.email === actor.email)
      throw new AppError(
        409,
        'Ask another administrator to disable or demote your account.',
      );
  }
  if (data.action === 'disable' && existing.disabled)
    throw new AppError(409, 'This account is already disabled.');
  if (data.action === 'enable' && !existing.disabled)
    throw new AppError(409, 'This account is already enabled.');
  if (data.action === 'revoke-admin' && existing.role !== 'admin')
    throw new AppError(409, 'This account has no saved administrator grant.');
  const sessionVersion = existing.sessionVersion ?? 0;
  if (
    !Number.isSafeInteger(sessionVersion) ||
    sessionVersion < 0 ||
    sessionVersion === Number.MAX_SAFE_INTEGER
  )
    throw new AppError(
      409,
      'Invalid session version. Ask an installation operator to inspect this account.',
    );
  const updated: RegisteredUser = {
    ...existing,
    version: existing.version + 1,
    sessionVersion: sessionVersion + 1,
    ...(data.action === 'disable'
      ? { disabled: true }
      : data.action === 'enable'
        ? { disabled: false }
        : {}),
    ...(data.action === 'revoke-admin' ? { role: 'developer' } : {}),
  };
  await save('ORG', `USER#${data.email}`, updated, existing.version);
}
