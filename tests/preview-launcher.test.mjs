import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewEnvironment } from '../scripts/preview.mjs';

test('preview launcher keeps only explicitly supported preview settings', () => {
  assert.deepEqual(
    previewEnvironment({
      PREVIEW_PORT: '4174',
      PREVIEW_ORIGIN: 'https://preview.example',
      PREVIEW_HOST: '0.0.0.0',
      HOME: '/operator',
      PATH: '/operator/bin',
      AWS_PROFILE: 'live',
      AWS_ACCESS_KEY_ID: 'private',
      AWS_SECRET_ACCESS_KEY: 'private',
      AWS_SESSION_TOKEN: 'private',
      CONFIG_SECRET_ARN: 'private',
      TABLE_NAME: 'live',
      WORKER_PROJECT: 'live',
      AWS_LAMBDA_FUNCTION_NAME: 'live',
      GOOGLE_CLIENT_SECRET: 'private',
      NODE_OPTIONS: '--require=/operator/inject.js',
      NODE_PATH: '/operator/modules',
      DEMO_MODE: 'false',
    }),
    {
      NODE_ENV: 'production',
      PREVIEW_PORT: '4174',
      PREVIEW_ORIGIN: 'https://preview.example',
      PREVIEW_HOST: '0.0.0.0',
    },
  );
  assert.deepEqual(previewEnvironment({}), { NODE_ENV: 'production' });
});
