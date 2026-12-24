import { credentialPair } from './sign-in-setup.js';
import { Auth, type AuthConfig } from '@auth/core';
import Google from '@auth/core/providers/google';
import GitHub from '@auth/core/providers/github';
import { config, demo, type Config } from './config.js';
import { AppError } from './domain.js';
import { get, list, save } from './store.js';
import type { Pipeline, RegisteredUser, User } from '../shared/types.js';
export function admission(c: Config, email: string, provider: string, hostedDomain?: string) {
  const normalized = email.toLowerCase();
  return c.adminEmails.includes(normalized) || c.allowedEmails.includes(normalized) ||
    (provider === 'google' && !!c.allowedGoogleDomain && hostedDomain === c.allowedGoogleDomain && normalized.endsWith(`@${c.allowedGoogleDomain}`));
}
// Membership is an explicit invitation, including before the first sign-in.
export async function admitted(c: Config, email: string, provider: string, hostedDomain?: string) {
  if (admission(c, email, provider, hostedDomain)) return true;
  const normalized = email.toLowerCase();
  return (await list<Pipeline>('ORG', 'PIPELINE#')).some(pipeline => pipeline.members.includes(normalized));
}
async function settings(): Promise<AuthConfig> {
  const c = await config();
  return {
    secret: c.authSecret, trustHost: true, basePath: '/api/auth',
    session: { strategy: 'jwt', maxAge: 8 * 60 * 60 },
    providers: [
      ...(credentialPair(c.googleClientId, c.googleClientSecret) === 'present' ? [Google({ clientId: c.googleClientId, clientSecret: c.googleClientSecret, authorization: { params: { scope: 'openid email profile', prompt: 'select_account' } } })] : []),
      ...(credentialPair(c.githubClientId, c.githubClientSecret) === 'present' ? [GitHub({ clientId: c.githubClientId, clientSecret: c.githubClientSecret, authorization: { params: { scope: 'read:user user:email' } } })] : [])
    ],
    callbacks: {
      async signIn({ user, account, profile }) {
        if (account?.provider === 'google') {
          if (profile?.email_verified !== true || typeof profile.email !== 'string') return false;
          user.email = profile.email.toLowerCase();
          return admitted(c, user.email, 'google', profile.hd as string | undefined);
        }
        if (account?.provider === 'github' && account.access_token) {
          const response = await fetch('https://api.github.com/user/emails', { headers: { Authorization: `Bearer ${account.access_token}`, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(10_000) });
          if (!response.ok) return false;
          const emails = await response.json() as { email: string; verified: boolean; primary: boolean }[];
          const approved = await Promise.all(emails.filter(e => e.verified).map(async e => ({ ...e, allowed: await admitted(c, e.email, 'github') })));
          const email = approved.filter(e => e.allowed).sort((a, b) => Number(b.primary) - Number(a.primary))[0];
          if (!email) return false; user.email = email.email.toLowerCase(); return true;
        }
        return false;
      },
      async jwt({ token, user, account, profile }) {
        if (account && user) { token.sub = `${account.provider}:${account.providerAccountId}`; token.email = user.email; token.provider = account.provider; token.hd = profile?.hd; }
        return token;
      },
      async session({ session, token }) {
        const email = String(token.email ?? '').toLowerCase();
        if (!await admitted(c, email, String(token.provider), token.hd as string | undefined)) return { ...session, user: undefined } as any;
        (session as any).user = { id: token.sub, email, name: token.name || email, role: c.adminEmails.includes(email) || (await get<RegisteredUser>('ORG', `USER#${email}`))?.role === 'admin' ? 'admin' : 'developer' };
        return session;
      }
    }
  };
}
export async function authRoute(request: Request) { return Auth(request, await settings()); }
export async function registerUser(user: User): Promise<User> {
  const existing = await get<RegisteredUser>('ORG', `USER#${user.email}`);
  const role = user.role === 'admin' || existing?.role === 'admin' ? 'admin' : 'developer';
  if (!existing || existing.id !== user.id || existing.name !== user.name || existing.role !== role) {
    try { await save('ORG', `USER#${user.email}`, { ...user, role, version: (existing?.version ?? 0) + 1 }, existing?.version); }
    catch (error) { if (!(error instanceof AppError && error.status === 409)) throw error; }
  }
  return { ...user, role };
}
export async function currentUser(request: Request): Promise<User> {
  if (demo) {
    const developer = request.headers.get('cookie')?.includes('demo-role=developer');
    return registerUser({ id: developer ? 'demo-dev' : 'demo-admin', email: developer ? 'developer@example.com' : 'admin@example.com', name: developer ? 'Alex Morgan' : 'Jordan Lee', role: developer ? 'developer' : 'admin' });
  }
  const url = new URL('/api/auth/session', process.env.APP_URL!);
  const response = await Auth(new Request(url, { headers: { cookie: request.headers.get('cookie') ?? '' } }), await settings());
  const session = await response.json();
  if (!session?.user?.id) throw new AppError(401, 'Please sign in.');
  return registerUser(session.user);
}
