import { expect, it } from 'vitest';
import { withMergeLock } from '../src/server/merge-lock.js';

it('coordinates repository branch merges across callers while allowing other branches and releases after failure', async () => {
  let started!: () => void, finish!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const first = withMergeLock('Example/Shared', 'stage', async () => {
    started();
    await pending;
    return 'first';
  });
  await entered;
  await expect(
    withMergeLock('example/shared', 'stage', async () => 'second'),
  ).rejects.toMatchObject({ status: 409 });
  await expect(
    withMergeLock('example/shared', 'qa', async () => 'independent'),
  ).resolves.toBe('independent');
  finish();
  await expect(first).resolves.toBe('first');
  await expect(
    withMergeLock('example/shared', 'stage', async () => {
      throw new Error('GitHub rejected merge');
    }),
  ).rejects.toThrow('GitHub rejected merge');
  await expect(
    withMergeLock('example/shared', 'stage', async () => 'retry'),
  ).resolves.toBe('retry');
});
