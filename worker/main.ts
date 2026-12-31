import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { get, list, save, promotionOwner } from '../src/server/store.js';
import { promotionItems } from '../src/server/promotion-items.js';
import { installation, repoArgs } from '../src/server/github.js';
import { AppError } from '../src/server/domain.js';
import type {
  Pipeline,
  Promotion,
  WorkItem,
  Activity,
} from '../src/shared/types.js';
import { cherryPick, git } from './git.js';
async function run() {
  const pipelineId = process.env.PIPELINE_ID!,
    id = process.env.PROMOTION_ID!,
    pk = `P#${pipelineId}`;
  let job = await get<Promotion>(pk, `PROMO#${id}`);
  if (!job || job.status !== 'queued') throw new Error('Job is not queued.');
  const update = async (patch: Partial<Promotion>) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const latest = (await get<Promotion>(pk, `PROMO#${id}`))!;
      job = {
        ...latest,
        ...patch,
        lastProgressAt: new Date().toISOString(),
        version: latest.version + 1,
      };
      try {
        await save(pk, `PROMO#${id}`, job, latest.version);
        return;
      } catch (e) {
        if (!(e instanceof AppError && e.status === 409) || attempt === 4)
          throw e;
      }
    }
  };
  const directory = await mkdtemp(path.join(tmpdir(), 'pipeline-'));
  try {
    await update({
      status: 'running',
      progress: 'Preparing repository',
      buildId: process.env.CODEBUILD_BUILD_ID,
    });
    const pipeline = (await get<Pipeline>('ORG', `PIPELINE#${pipelineId}`))!;
    if (!pipeline?.active) throw new Error('Pipeline is inactive.');
    if ((await promotionOwner(pk, job)) !== job.id)
      throw new Error('Work item reservation changed.');
    const items = promotionItems(
      await list<WorkItem>(pk, 'ITEM#'),
      job,
      pipeline,
    );
    const gh = await installation(pipeline),
      repo = repoArgs(pipeline);
    const auth = (await gh.auth({ type: 'installation' })) as { token: string };
    // The token stays out of command arguments, remote URLs, and build logs.
    const askpass = path.join(directory, 'askpass.sh');
    await writeFile(
      askpass,
      '#!/bin/sh\ncase "$1" in *Username*) echo x-access-token ;; *) printf "%s\\n" "$PIPELINE_GIT_TOKEN" ;; esac\n',
      { mode: 0o700 },
    );
    const env = {
      ...process.env,
      GIT_ASKPASS: askpass,
      PIPELINE_GIT_TOKEN: auth.token,
    };
    const cwd = path.join(directory, 'repo');
    await git(
      directory,
      [
        'clone',
        '--no-checkout',
        '--',
        `https://github.com/${pipeline.repository}.git`,
        cwd,
      ],
      env,
    );
    await git(cwd, ['config', 'user.name', 'ReleaseStride'], env);
    await git(
      cwd,
      ['config', 'user.email', 'releasestride@users.noreply.github.com'],
      env,
    );
    const baseSha = await git(
      cwd,
      [
        'rev-parse',
        `refs/remotes/origin/${pipeline.stages[job.targetIndex].branch}`,
      ],
      env,
    );
    await git(cwd, ['checkout', '-b', job.branch, baseSha], env);
    // Grouped work items share a squash SHA. Apply each unique commit exactly once.
    const shas = [...new Set(items.map((i) => i.commitSha!))];
    await update({ progress: 'Applying selected commits' });
    const result = await cherryPick(cwd, shas, env);
    const headSha = await git(cwd, ['rev-parse', 'HEAD'], env);
    await update({ progress: 'Pushing promotion branch' });
    await git(cwd, ['push', 'origin', `HEAD:refs/heads/${job.branch}`], env);
    if (!result.ok) {
      const conflictItemId = items.find(
        (i) => i.commitSha === shas[result.index],
      )!.id;
      await update({
        status: 'conflict',
        progress: 'Waiting for conflict resolution',
        baseSha,
        headSha,
        conflictFiles: result.files,
        conflictItemId,
        remainingShas: shas.slice(result.index),
      });
    } else {
      const pr = await gh.pulls.create({
        ...repo,
        head: job.branch,
        base: pipeline.stages[job.targetIndex].branch,
        title: `${job.kind ? 'Backport hotfix' : 'Promote'} ${items.map((i) => i.key).join(', ')}`,
        body: `${job.kind ? 'Hotfix propagation: review this independent backport. Production Git progress is retained; merging records only this earlier stage. No next-stage PR is queued automatically.\n\n' : ''}Selected work items, in order:\n${items.map((i) => `- ${i.key}: ${i.title} (${i.commitSha})`).join('\n')}\n\nReview the complete diff and require CI checks. ${job.kind ? 'Use Merge backport in ReleaseStride to squash merge this PR and record this stage.' : 'Choose Promote in ReleaseStride to squash merge this PR, move the selected work items, and prepare the following stage PR.'} This records Git promotion; environment deployment is handled by your repository workflows.`,
      });
      await update({
        status: 'awaiting_merge',
        progress: 'PR ready for review',
        baseSha,
        headSha,
        prNumber: pr.data.number,
        prUrl: pr.data.html_url,
      });
    }
    const event: Activity = {
      id: randomUUID(),
      pipelineId,
      actor: 'Git worker',
      message: result.ok
        ? 'Promotion PR is ready for review.'
        : 'Promotion blocked by merge conflicts. Administrator can request resolution from the work item owner.',
      createdAt: new Date().toISOString(),
      version: 1,
    };
    await save(pk, `EVENT#${event.createdAt}#${event.id}`, event).catch(() =>
      console.error('Worker activity event could not be saved.'),
    );
  } catch (error) {
    // Do not print Git stderr: remote errors could contain sensitive information.
    await update({
      status: 'failed',
      progress: 'Worker failed',
      error:
        'Git worker failed. Inspect repository settings and CodeBuild status, then cancel this promotion to release its work item reservations.',
    });
    throw new Error(
      'Promotion worker failed; work item reservations retained for administrator review.',
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
run().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
