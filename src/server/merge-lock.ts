import { randomUUID } from 'node:crypto';
import { AppError } from './domain.js';
import { releaseClaim, writeAll } from './store.js';

// Coordinate all app-initiated merges into this repository branch, including
// pipelines that share a repository. Review and worker preparation never hold it.
export async function withMergeLock<T>(
  repository: string,
  branch: string,
  merge: () => Promise<T>,
): Promise<T> {
  const claim = {
    pk: `REPO#${repository.toLowerCase()}`,
    sk: `MERGE#${branch}`,
    owner: randomUUID(),
    scope: 0,
  };
  try {
    await writeAll([], undefined, [], { acquire: [claim] });
  } catch (error) {
    if (error instanceof AppError && error.status === 409)
      throw new AppError(
        409,
        `Another merge into ${branch} is in progress. Retry when it finishes.`,
      );
    throw error;
  }
  try {
    return await merge();
  } finally {
    await releaseClaim(claim);
  }
}
