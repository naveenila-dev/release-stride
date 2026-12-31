import { z } from 'zod';
import type { Pipeline, User, WorkItem } from '../shared/types.js';
export class AppError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export function requireAdmin(user: User) {
  if (user.role !== 'admin')
    throw new AppError(403, 'Administrator access required.');
}
export function requireMember(user: User, pipeline: Pipeline) {
  if (user.role !== 'admin' && !pipeline.members.includes(user.email))
    throw new AppError(403, 'You are not a member of this pipeline.');
}
export function requireActive(pipeline: Pipeline) {
  if (!pipeline.active)
    throw new AppError(
      409,
      'This pipeline is inactive. Reactivate it before making changes.',
    );
}
export const branchSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/)
  .refine(
    (s) =>
      !s.includes('..') &&
      !s.includes('//') &&
      !s.includes('@{') &&
      !s.endsWith('/') &&
      !s.endsWith('.') &&
      s.split('/').every((p) => !p.startsWith('.') && !p.endsWith('.lock')),
    'Invalid Git branch name',
  );
export const repositorySchema = z
  .string()
  .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);
export const MAX_PIPELINE_STAGES = 8;
export const repositorySetupSchema = z
  .object({
    repository: repositorySchema,
    installationId: z.number().int().positive(),
    stages: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(40),
          branch: branchSchema,
        }),
      )
      .min(2)
      .max(MAX_PIPELINE_STAGES),
  })
  .refine(
    (p) => new Set(p.stages.map((s) => s.branch)).size === p.stages.length,
    'Every stage must use a different branch',
  );
export const pipelineSchema = repositorySetupSchema.safeExtend({
  name: z.string().trim().min(2).max(80),
  members: z
    .array(
      z
        .string()
        .email()
        .transform((s) => s.toLowerCase()),
    )
    .min(1)
    .max(100),
});
export const itemSchema = z.object({
  key: z
    .string()
    .trim()
    .regex(/^[A-Za-z][A-Za-z0-9-]{1,29}$/)
    .transform((s) => s.toUpperCase()),
  title: z.string().trim().min(3).max(140),
  type: z.enum(['feature', 'bug', 'task']),
});
export function branchFor(sequence: number) {
  return `work/${String(sequence).padStart(6, '0')}`;
}
export function requireReleaseManager(user: User, pipeline: Pipeline) {
  requireMember(user, pipeline);
  if (user.role !== 'admin' && !pipeline.releaseManagers?.includes(user.email))
    throw new AppError(403, 'Release manager access required.');
}
export function validateSelection(
  items: WorkItem[],
  targetIndex: number,
  pipeline: Pipeline,
) {
  if (
    !items.length ||
    items.length > 20 ||
    targetIndex < 1 ||
    targetIndex >= pipeline.stages.length
  )
    throw new AppError(400, 'Select 1–20 work items and a valid target stage.');
  if (
    items.some(
      (i) =>
        !!i.hotfix ||
        i.status !== 'ready' ||
        i.stageIndex !== targetIndex - 1 ||
        !i.commitSha,
    )
  )
    throw new AppError(
      409,
      'All selected items must be ready in the immediately preceding stage.',
    );
  if (new Set(items.map((i) => i.id)).size !== items.length)
    throw new AppError(400, 'Duplicate work items.');
}
export function validatePullRequestBranches(
  pr: {
    base: { ref: string; repo: { full_name: string } | null };
    head: { ref: string; repo: { full_name: string } | null };
  },
  repository: string,
  base: string,
  head: string,
) {
  if (
    pr.base.ref !== base ||
    pr.head.ref !== head ||
    pr.base.repo?.full_name.toLowerCase() !== repository.toLowerCase() ||
    pr.head.repo?.full_name.toLowerCase() !== repository.toLowerCase()
  )
    throw new AppError(
      409,
      `Expected a PR from ${repository}:${head} into ${base}. Select the PR for this work item and stage.`,
    );
}
export function verifiedPullRequest(
  pr: {
    merged: boolean;
    base: { ref: string; repo: { full_name: string } | null };
    head: { ref: string; repo: { full_name: string } | null };
    merge_commit_sha: string | null;
  },
  repository: string,
  base: string,
  head: string,
) {
  validatePullRequestBranches(pr, repository, base, head);
  if (!pr.merged || !pr.merge_commit_sha)
    throw new AppError(409, 'This PR has not been merged yet.');
  return pr.merge_commit_sha;
}
