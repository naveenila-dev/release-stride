import { describe, expect, it } from 'vitest';
import {
  get,
  lock,
  lockOwner,
  nextWorkItemNumber,
  save,
  unlock,
  writeAll,
} from '../src/server/store.js';
import type { Activity } from '../src/shared/types.js';
describe('conditional persistence', () => {
  it('rejects stale writes and keeps transactional updates atomic', async () => {
    const pk = 'P#store-test',
      entity: Activity = {
        id: 'x',
        pipelineId: 'store-test',
        actor: 'test',
        message: 'initial',
        createdAt: '',
        version: 1,
      };
    await save(pk, 'EVENT#x', entity);
    await expect(
      save(pk, 'EVENT#x', { ...entity, version: 2 }),
    ).rejects.toThrow();
    await expect(
      writeAll([
        { pk, sk: 'EVENT#y', entity: { ...entity, id: 'y' } },
        { pk, sk: 'EVENT#x', entity: { ...entity, version: 2 }, expected: 0 },
      ]),
    ).rejects.toThrow();
    expect(await get(pk, 'EVENT#y')).toBeUndefined();
    expect((await get<Activity>(pk, 'EVENT#x'))!.version).toBe(1);
  });
  it('does not release a lock owned by another promotion', async () => {
    const pk = 'P#lock-test';
    await lock(pk, 'first');
    await expect(lock(pk, 'second')).rejects.toThrow();
    await unlock(pk, 'second');
    await expect(lock(pk, 'second')).rejects.toThrow();
    await expect(writeAll([], { pk, owner: 'second' })).rejects.toThrow();
    await unlock(pk, 'first');
    await expect(lock(pk, 'second')).resolves.toBeUndefined();
  });
});

it('checks read dependencies atomically before writing or releasing a temporary lock', async () => {
  const pk = 'P#guard-test',
    entity: Activity = {
      id: 'source',
      pipelineId: 'guard-test',
      actor: 'test',
      message: 'initial',
      createdAt: '',
      version: 1,
    };
  await save(pk, 'EVENT#source', entity);
  await lock(pk, 'temporary');
  for (const check of [
    { pk, sk: 'EVENT#source', expected: 2 },
    { pk, sk: 'EVENT#source' },
    { pk, sk: 'LOCK' as const, owner: 'other' },
  ]) {
    await expect(
      writeAll(
        [{ pk, sk: 'EVENT#result', entity }],
        { pk, owner: 'temporary' },
        [check],
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(await get(pk, 'EVENT#result')).toBeUndefined();
    expect(await lockOwner(pk)).toBe('temporary');
  }
  await writeAll(
    [{ pk, sk: 'EVENT#result', entity }],
    { pk, owner: 'temporary' },
    [
      { pk, sk: 'EVENT#source', expected: 1 },
      { pk, sk: 'EVENT#missing' },
    ],
  );
  expect(await get(pk, 'EVENT#result')).toEqual(entity);
  expect(await lockOwner(pk)).toBeUndefined();
});

it('allocates distinct monotonically increasing numbers under concurrent creation', async () => {
  const numbers = await Promise.all(
    Array.from({ length: 100 }, () => nextWorkItemNumber()),
  );
  expect(new Set(numbers).size).toBe(100);
  expect(numbers.at(-1)! - numbers[0]).toBe(99);
  expect(await nextWorkItemNumber()).toBe(numbers.at(-1)! + 1);
});
