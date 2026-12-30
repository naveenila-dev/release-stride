import {
  GetSecretValueCommand,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager';
import { z } from 'zod';
const schema = z.object({
  appUrl: z.string().default(''),
  authSecret: z.string().min(32),
  adminEmails: z.array(z.string().email()).min(1),
  allowedEmails: z.array(z.string().email()).default([]),
  allowedGoogleDomain: z.string().default(''),
  googleClientId: z.string().default(''),
  googleClientSecret: z.string().default(''),
  githubClientId: z.string().default(''),
  githubClientSecret: z.string().default(''),
  githubWebhookSecret: z.string().default(''),
  githubAppId: z.string().default(''),
  githubPrivateKey: z.string().default(''),
});
export type Config = z.infer<typeof schema>;
export const demo =
  process.env.DEMO_MODE === 'true' && !process.env.AWS_LAMBDA_FUNCTION_NAME;
let cache: { value: Config; until: number } | undefined;
export async function config(): Promise<Config> {
  if (demo)
    return schema.parse({
      authSecret: 'local-demo-only-not-for-use-on-aws-123',
      adminEmails: ['admin@example.com'],
      allowedEmails: ['developer@example.com'],
    });
  if (cache && cache.until > Date.now()) return cache.value;
  if (!process.env.CONFIG_SECRET_ARN)
    throw new Error('CONFIG_SECRET_ARN is required.');
  const result = await new SecretsManagerClient({}).send(
    new GetSecretValueCommand({ SecretId: process.env.CONFIG_SECRET_ARN }),
  );
  const value = schema.parse(JSON.parse(result.SecretString!));
  value.adminEmails = value.adminEmails.map((s) => s.toLowerCase());
  value.allowedEmails = value.allowedEmails.map((s) => s.toLowerCase());
  value.allowedGoogleDomain = value.allowedGoogleDomain.toLowerCase();
  cache = { value, until: Date.now() + 60_000 };
  return value;
}
