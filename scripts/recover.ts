import { parseArgs } from 'node:util';
import {
  CodeBuildClient,
  BatchGetBuildsCommand,
} from '@aws-sdk/client-codebuild';
import { get, save } from '../src/server/store.js';
import { installation, repoArgs } from '../src/server/github.js';
import type { Pipeline, Promotion } from '../src/shared/types.js';
if (process.env.DEMO_MODE === 'true')
  throw new Error('Unset DEMO_MODE before recovery.');
const { values } = parseArgs({
  options: {
    pipeline: { type: 'string' },
    promotion: { type: 'string' },
    build: { type: 'string' },
  },
});
if (
  !values.pipeline ||
  !values.promotion ||
  !values.build ||
  !process.env.TABLE_NAME ||
  !process.env.CONFIG_SECRET_ARN
)
  throw new Error(
    'Provide --pipeline ID --promotion ID --build CODEBUILD_BUILD_ID, TABLE_NAME, and CONFIG_SECRET_ARN.',
  );
const pk = `P#${values.pipeline}`,
  sk = `PROMO#${values.promotion}`;
const job = await get<Promotion>(pk, sk),
  pipeline = await get<Pipeline>('ORG', `PIPELINE#${values.pipeline}`);
if (!job || !pipeline || ['completed', 'conflict'].includes(job.status))
  throw new Error('Job not found or does not require this recovery.');
const result = await new CodeBuildClient({}).send(
  new BatchGetBuildsCommand({ ids: [values.build] }),
);
const build = result.builds?.[0];
if (
  !build ||
  build.buildStatus === 'IN_PROGRESS' ||
  build.environment?.environmentVariables?.find((e) => e.name === 'PIPELINE_ID')
    ?.value !== values.pipeline ||
  build.environment.environmentVariables.find((e) => e.name === 'PROMOTION_ID')
    ?.value !== values.promotion
)
  throw new Error(
    'Build is still running or does not belong to this promotion. No changes made.',
  );
const gh = await installation(pipeline),
  repo = repoArgs(pipeline);
const prs = await gh.pulls.list({
  ...repo,
  state: 'all',
  head: `${repo.owner}:${job.branch}`,
  base: pipeline.stages[job.targetIndex].branch,
});
const pr = prs.data.find((p) => p.state === 'open' || p.merged_at);
const recovered: Promotion = {
  ...job,
  version: job.version + 1,
  buildId: values.build,
  ...(pr
    ? {
        status: 'awaiting_merge',
        prNumber: pr.number,
        prUrl: pr.html_url,
        error: undefined,
      }
    : {
        status: 'failed',
        error:
          'Recovered terminal worker. Inspect any remote promotion branch, then Cancel in the app to release the lock.',
      }),
};
await save(pk, sk, recovered, job.version);
console.log(
  pr
    ? 'Reattached promotion PR. Review/squash merge if needed, then Verify merged PR in the app.'
    : 'Recorded worker failure. Cancel the promotion in the app after reviewing the remote branch.',
);
console.log(
  'The selected work items remain reserved until completion or cancellation.',
);
