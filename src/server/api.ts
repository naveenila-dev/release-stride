import { initialStageIndex } from '../shared/hotfix.js';
import {
  backportHotfix,
  createHotfix,
  hotfixPolicySchema,
  hotfixSchema,
  mergeHotfix,
  setHotfixPolicy,
  discardHotfix,
  prepareHotfix,
} from './hotfixes.js';
import { retryWorkBranch } from './branch-retry.js';
import { reconcileGithub } from './reconciliation.js';
import { onboarding } from './onboarding.js';
import { appInstallationUrl } from './github.js';
import { reassignWorkItem, reassignmentSchema } from './reassignment.js';
import {
  retryWebhookDelivery,
  webhookDeliveries,
} from './webhook-deliveries.js';
import { deliveryIdSchema } from './webhook-queue.js';
import { integrationHealth } from './integration-health.js';
import { deploymentTracking, demoDeploymentTracking } from './deployments.js';
import { queuePromotion, mergePromotion } from './promotions.js';
import { advanceItems } from './advance.js';
import { updateUserAccess, userAccessSchema } from './user-access.js';
import {
  dependencyIdsSchema,
  orderPromotion,
  validateDependencies,
} from './dependencies.js';
import { demoReadiness, pullRequestReadiness } from './readiness.js';
import { githubWebhook } from './webhook.js';
import { randomUUID } from 'node:crypto';
import { stoppedWorker, workerRecovery } from './worker-recovery.js';
import { z, ZodError } from 'zod';
import { authRoute, currentUser } from './auth.js';
import { config, demo } from './config.js';
import { seed, resetDemo, currentDemoScenario } from './demo.js';
import { demoScenarios } from '../shared/demo.js';
import {
  AppError,
  branchFor,
  itemSchema,
  pipelineSchema,
  repositorySchema,
  repositorySetupSchema,
  requireActive,
  requireAdmin,
  requireMember,
  requireReleaseManager,
  validateSelection,
} from './domain.js';
import {
  findRepositoryInstallation,
  listRepositoryCollaborators,
  lookupGithubMember,
  ensureRepositoryCollaborator,
  closeDevelopmentPullRequests,
  createBranch,
  installation,
  mergePullRequest,
  repoArgs,
  prepareRepository,
  previewRepositorySetup,
} from './github.js';
import {
  get,
  list,
  lock,
  promotionOwner,
  promotionClaims,
  migratePromotionLocks,
  nextWorkItemNumber,
  save,
  unlock,
  writeAll,
} from './store.js';
import type {
  Activity,
  GithubState,
  Board,
  ConflictRequest,
  Pipeline,
  Promotion,
  RegisteredUser,
  Organization,
  User,
  WorkItem,
} from '../shared/types.js';
const now = () => new Date().toISOString();
const json = (value: unknown, status = 200) =>
  Response.json(value, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
const body = async (req: Request) => {
  const raw = await req.text();
  if (Buffer.byteLength(raw) > 32_768)
    throw new AppError(413, 'Request too large.');
  try {
    return JSON.parse(raw);
  } catch {
    throw new AppError(400, 'Invalid JSON.');
  }
};
async function must<T>(pk: string, sk: string) {
  const entity = await get<T>(pk, sk);
  if (!entity) throw new AppError(404, 'Record not found.');
  return entity;
}
export async function activity(
  pipelineId: string,
  actor: string,
  message: string,
) {
  const item: Activity = {
    id: randomUUID(),
    pipelineId,
    actor,
    message,
    createdAt: now(),
    version: 1,
  };
  await save(
    `P#${pipelineId}`,
    `EVENT#${item.createdAt}#${item.id}`,
    item,
  ).catch(() =>
    console.error('Activity event could not be saved', {
      pipelineId,
      eventId: item.id,
    }),
  );
}
async function board(pipeline: Pipeline): Promise<Board> {
  const pk = `P#${pipeline.id}`;
  const [items, promotions, requests, events] = await Promise.all([
    list<WorkItem>(pk, 'ITEM#'),
    list<Promotion>(pk, 'PROMO#'),
    list<ConflictRequest>(pk, 'REQUEST#'),
    list<Activity>(pk, 'EVENT#'),
  ]);
  return {
    pipeline,
    items,
    github: await get<GithubState>(pk, 'GITHUB'),
    promotions: promotions.sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    ),
    requests,
    activity: events
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 50),
  };
}
async function userDirectory(
  memberEmails: string[],
): Promise<RegisteredUser[]> {
  const known = await list<RegisteredUser>('ORG', 'USER#');
  const c = await config();
  const emails = [
    ...new Set([
      ...known.map((user) => user.email),
      ...c.allowedEmails,
      ...c.adminEmails,
      ...memberEmails,
    ]),
  ];
  return emails.map((email) => ({
    ...(known.find((user) => user.email === email) ?? {
      id: `invited:${email}`,
      email,
      name: email,
      role: 'developer' as const,
      version: 0,
      pendingSignIn: true,
    }),
    bootstrapAdmin: c.adminEmails.includes(email),
  }));
}
async function handle(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname,
    method = request.method;
  if (demo) await seed();
  if (path === '/api/webhooks/github' && method === 'POST')
    return githubWebhook(request);
  if (path === '/api/health') return json({ status: 'ok' });
  if (demo && path === '/api/demo-role' && method === 'POST') {
    checkOrigin(request);
    const { role } = z
      .object({ role: z.enum(['admin', 'developer']) })
      .parse(await body(request));
    return Response.json(
      { ok: true },
      {
        headers: {
          'Set-Cookie': `demo-role=${role}; Path=/; SameSite=Lax; HttpOnly`,
          'Cache-Control': 'no-store',
        },
      },
    );
  }
  if (path.startsWith('/api/auth/')) return authRoute(request);
  if (method !== 'GET') checkOrigin(request);
  const user = await currentUser(request);
  if (path === '/api/me') return json({ user, demo });
  if (path === '/api/onboarding' && method === 'GET') {
    requireAdmin(user);
    const pipelineId = new URL(request.url).searchParams.get('pipelineId');
    const selected = pipelineId
      ? await must<Pipeline>('ORG', `PIPELINE#${pipelineId}`)
      : null;
    return json(
      onboarding(
        await config(),
        selected ? await board(selected) : null,
        process.env.APP_URL!,
        demo,
      ),
    );
  }
  if (path === '/api/demo-scenario') {
    if (!demo) throw new AppError(404, 'Route not found.');
    if (method === 'GET') return json({ scenario: currentDemoScenario() });
    if (method === 'POST') {
      requireAdmin(user);
      const { scenario } = z
        .object({ scenario: z.enum(demoScenarios.map((value) => value.id)) })
        .parse(await body(request));
      resetDemo(scenario);
      return json({ scenario, simulated: true });
    }
    throw new AppError(404, 'Route not found.');
  }
  if (path === '/api/organization' && method === 'GET')
    return json(
      (await get<Organization>('ORG', 'SETTINGS')) ?? {
        name: 'ReleaseStride',
        logoUrl: '',
        version: 0,
      },
    );
  if (path === '/api/organization' && method === 'POST') {
    requireAdmin(user);
    const data = z
      .object({
        name: z.string().trim().min(1).max(80),
        logoUrl: z.union([
          z.literal(''),
          z
            .url()
            .refine(
              (value) => value.startsWith('https://'),
              'Use an HTTPS logo URL',
            ),
        ]),
        version: z.number().int().min(0),
      })
      .parse(await body(request));
    await save(
      'ORG',
      'SETTINGS',
      { ...data, version: data.version + 1 },
      data.version || undefined,
    );
    return json({ ok: true });
  }
  if (path === '/api/users' && method === 'GET') {
    requireAdmin(user);
    return json(
      await userDirectory(
        (await list<Pipeline>('ORG', 'PIPELINE#')).flatMap(
          (pipeline) => pipeline.members,
        ),
      ),
    );
  }
  if (path === '/api/users/access' && method === 'POST') {
    requireAdmin(user);
    const data = userAccessSchema.parse(await body(request));
    await updateUserAccess(user, data);
    await activity(
      'organization',
      user.email,
      `Account access ${data.action}: ${data.email}. App membership and GitHub repository access retained.`,
    );
    return json({ ok: true, simulated: demo });
  }
  if (path === '/api/users/admin' && method === 'POST') {
    requireAdmin(user);
    const { email } = z
      .object({ email: z.email().transform((s) => s.toLowerCase()) })
      .parse(await body(request));
    const existing = await must<RegisteredUser>('ORG', `USER#${email}`);
    if (existing.disabled)
      throw new AppError(
        409,
        'Enable this account before granting administrator access.',
      );
    await save(
      'ORG',
      `USER#${email}`,
      { ...existing, role: 'admin', version: existing.version + 1 },
      existing.version,
    );
    await activity(
      'organization',
      user.email,
      `Granted administrator access to ${email}.`,
    );
    return json({ ok: true });
  }
  if (path === '/api/github/app-installation' && method === 'GET') {
    requireAdmin(user);
    return json({
      installationUrl: demo ? null : await appInstallationUrl(),
      simulated: demo,
    });
  }
  if (path === '/api/github/installation' && method === 'POST') {
    requireAdmin(user);
    const { repository } = z
      .object({ repository: repositorySchema })
      .parse(await body(request));
    return json({
      installationId: demo ? 1 : await findRepositoryInstallation(repository),
      simulated: demo,
    });
  }
  if (path === '/api/pipelines' && method === 'GET') {
    return json(
      (await list<Pipeline>('ORG', 'PIPELINE#')).filter(
        (p) => user.role === 'admin' || p.members.includes(user.email),
      ),
    );
  }
  if (path === '/api/pipelines/preflight' && method === 'POST') {
    requireAdmin(user);
    const data = repositorySetupSchema.parse(await body(request));
    return json(await previewRepositorySetup(data, demo));
  }
  if (path === '/api/pipelines' && method === 'POST') {
    requireAdmin(user);
    const data = pipelineSchema.parse(await body(request));
    const pipeline: Pipeline = {
      ...data,
      releaseManagers: [
        ...new Set([
          user.email,
          ...(await list<RegisteredUser>('ORG', 'USER#'))
            .filter((u) => u.role === 'admin')
            .map((u) => u.email),
        ]),
      ],
      id: randomUUID(),
      active: true,
      createdAt: now(),
      version: 1,
    };
    const createdBranches = demo ? [] : await prepareRepository(pipeline);
    // Capture stage heads before exposing the new pipeline to users and webhooks.
    if (!demo) await reconcileGithub(pipeline);
    await save('ORG', `PIPELINE#${pipeline.id}`, pipeline);
    await activity(
      pipeline.id,
      user.email,
      `Created pipeline.${createdBranches.length ? ' Created stage branches: ' + createdBranches.join(', ') + '.' : ''}`,
    );
    return json(pipeline, 201);
  }
  const match = path.match(/^\/api\/pipelines\/([^/]+)(.*)$/);
  if (!match) throw new AppError(404, 'Route not found.');
  const pipeline = await must<Pipeline>('ORG', `PIPELINE#${match[1]}`),
    pk = `P#${pipeline.id}`,
    tail = match[2];
  requireMember(user, pipeline);
  if (tail === '/webhook-deliveries' && method === 'GET') {
    requireReleaseManager(user, pipeline);
    return json(await webhookDeliveries(pipeline));
  }
  const retryDelivery = tail.match(/^\/webhook-deliveries\/([^/]+)\/retry$/);
  if (retryDelivery && method === 'POST') {
    requireReleaseManager(user, pipeline);
    const { version } = z
      .object({ version: z.number().int().positive() })
      .parse(await body(request));
    await retryWebhookDelivery(
      pipeline,
      deliveryIdSchema.parse(retryDelivery[1]),
      version,
      user,
    );
    return json({ ok: true, queued: true }, 202);
  }
  if (!tail && method === 'GET') return json(await board(pipeline));
  const deploymentMatch = tail.match(/^\/deployments\/([^/]+)$/);
  if (deploymentMatch && method === 'GET') {
    const index = z
      .string()
      .regex(/^(0|[1-9]\d*)$/)
      .transform(Number)
      .pipe(
        z
          .number()
          .int()
          .min(0)
          .max(pipeline.stages.length - 1),
      )
      .parse(deploymentMatch[1]);
    return json(
      demo
        ? demoDeploymentTracking(pipeline, index)
        : await deploymentTracking(pipeline, index),
    );
  }
  if (tail === '/integration-health' && method === 'GET') {
    requireReleaseManager(user, pipeline);
    return json(await integrationHealth(pipeline));
  }
  if (tail === '/worker-recovery' && method === 'GET') {
    requireReleaseManager(user, pipeline);
    return json(
      await workerRecovery(
        pipeline,
        new URL(request.url).searchParams.get('promotionId') ?? undefined,
      ),
    );
  }
  const readinessMatch = tail.match(
    /^\/(items|promotions)\/([^/]+)\/readiness$/,
  );
  if (readinessMatch && method === 'GET') {
    let prNumber: number | undefined, base: string, head: string;
    if (readinessMatch[1] === 'promotions') {
      const job = await must<Promotion>(pk, `PROMO#${readinessMatch[2]}`);
      if (!job.prNumber)
        throw new AppError(
          409,
          job.status === 'conflict'
            ? 'Resolve the promotion conflict and submit the resolution to open a PR for review.'
            : 'No promotion PR yet. Wait for the worker, or use Reconcile worker if it has stopped.',
        );
      prNumber = job.prNumber;
      base = pipeline.stages[job.targetIndex].branch;
      head = job.branch;
    } else {
      const item = await must<WorkItem>(pk, `ITEM#${readinessMatch[2]}`);
      if (
        item.stageIndex !== initialStageIndex(pipeline, item) ||
        item.status !== 'in_progress'
      )
        throw new AppError(
          409,
          'Use the promotion PR readiness for work already merged into a stage.',
        );
      prNumber = item.sourcePr;
      base = pipeline.stages[initialStageIndex(pipeline, item)].branch;
      head = item.branch;
      if (!prNumber && !demo) {
        const gh = await installation(pipeline),
          repo = repoArgs(pipeline);
        const prs = await gh.paginate(gh.pulls.list, {
          ...repo,
          state: 'all',
          head: `${repo.owner}:${head}`,
          base,
          per_page: 100,
        });
        prNumber = prs[0]?.number;
      }
      if (demo) prNumber ??= 42;
      if (!prNumber)
        throw new AppError(
          409,
          'No initial PR found. Push commits to the work branch. Use the Hotfixes view for a hotfix production PR, or Promote for normal development work.',
        );
    }
    return json(
      demo
        ? demoReadiness(prNumber)
        : await pullRequestReadiness(pipeline, prNumber, base, head),
    );
  }
  if (tail === '/reconcile-github' && method === 'POST') {
    requireReleaseManager(user, pipeline);
    return json(demo ? { simulated: true } : await reconcileGithub(pipeline));
  }
  if (tail === '/github-alerts/acknowledge' && method === 'POST') {
    requireReleaseManager(user, pipeline);
    const { key } = z
      .object({ key: z.string().min(1) })
      .parse(await body(request));
    const state = await must<GithubState>(pk, 'GITHUB');
    if (!state.alerts.some((a) => a.key === key && a.kind === 'branch_moved'))
      throw new AppError(404, 'Movement alert not found.');
    await save(
      pk,
      'GITHUB',
      {
        ...state,
        alerts: state.alerts.map((a) =>
          a.key === key ? { ...a, acknowledgedAt: now() } : a,
        ),
        version: state.version + 1,
      },
      state.version,
    );
    await activity(
      pipeline.id,
      user.email,
      'Acknowledged GitHub branch movement: ' + key,
    );
    return json({ ok: true });
  }
  if (tail === '/users' && method === 'GET') {
    requireReleaseManager(user, pipeline);
    return json(await userDirectory(pipeline.members));
  }
  if (tail === '/members/github' && method === 'GET') {
    requireReleaseManager(user, pipeline);
    const page = z.coerce
      .number()
      .int()
      .min(1)
      .max(1000)
      .parse(new URL(request.url).searchParams.get('page') ?? '1');
    return json(
      demo
        ? {
            collaborators:
              page === 1
                ? [
                    {
                      id: 1,
                      githubLogin: 'demo-collaborator',
                      name: 'Demo collaborator',
                      email: 'collaborator@example.com',
                      repositoryRole: 'write',
                    },
                    {
                      id: 2,
                      githubLogin: 'demo-private-email',
                      name: 'Private email example',
                      email: '',
                      repositoryRole: 'read',
                    },
                  ]
                : [],
            nextPage: null,
          }
        : await listRepositoryCollaborators(pipeline, page),
    );
  }
  if (tail === '/members/lookup' && method === 'POST') {
    requireReleaseManager(user, pipeline);
    const { identifier } = z
      .object({ identifier: z.string().trim().min(1).max(254) })
      .parse(await body(request));
    const email = z.email().safeParse(identifier);
    if (email.success) {
      const normalized = email.data.toLowerCase();
      const known = await get<RegisteredUser>('ORG', `USER#${normalized}`);
      return json({
        email: normalized,
        githubLogin: pipeline.memberGithubLogins?.[normalized] ?? '',
        name: known?.name ?? normalized,
      });
    }
    const username = z
      .string()
      .regex(
        /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/,
        'Enter an email address or GitHub username',
      )
      .parse(identifier.replace(/^@/, ''));
    if (demo) return json({ email: '', githubLogin: username, name: username });
    const candidate = await lookupGithubMember(pipeline, username);
    const linkedEmail = Object.entries(pipeline.memberGithubLogins ?? {}).find(
      ([, login]) =>
        login.toLowerCase() === candidate.githubLogin.toLowerCase(),
    )?.[0];
    return json({ ...candidate, email: linkedEmail ?? candidate.email });
  }
  if (tail === '/members' && method === 'POST') {
    requireReleaseManager(user, pipeline);
    const data = z
      .object({
        memberGithubLogins: z
          .record(
            z.email().transform((s) => s.toLowerCase()),
            z
              .string()
              .trim()
              .regex(
                /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/,
                'Enter a valid GitHub username',
              ),
          )
          .optional(),
        members: z
          .array(z.email().transform((s) => s.toLowerCase()))
          .min(1)
          .max(100),
        releaseManagers: z
          .array(z.email().transform((s) => s.toLowerCase()))
          .max(100),
        version: z.number().int().positive(),
      })
      .parse(await body(request));
    if (data.version !== pipeline.version)
      throw new AppError(409, 'Pipeline changed. Refresh and retry.');
    if (data.releaseManagers.some((email) => !data.members.includes(email)))
      throw new AppError(400, 'Release managers must be pipeline members.');
    if (user.role !== 'admin' && !data.releaseManagers.includes(user.email))
      throw new AppError(
        400,
        'Ask another release manager or administrator to remove your access.',
      );
    const memberGithubLogins = Object.fromEntries(
      data.members
        .map((email) => [
          email,
          data.memberGithubLogins === undefined
            ? pipeline.memberGithubLogins?.[email]
            : data.memberGithubLogins[email],
        ])
        .filter((entry): entry is [string, string] => !!entry[1]),
    );
    const githubUsernames = Object.values(memberGithubLogins).map((login) =>
      login.toLowerCase(),
    );
    if (new Set(githubUsernames).size !== githubUsernames.length)
      throw new AppError(
        400,
        'Each GitHub username can be linked to only one member in this pipeline.',
      );
    const repositoryAccess: Record<string, string> = Object.fromEntries(
      data.members
        .filter((email) => !memberGithubLogins[email])
        .map((email) => [email, 'needs_github_username']),
    );
    for (const [email, username] of Object.entries(memberGithubLogins)) {
      repositoryAccess[email] = demo
        ? 'invited'
        : await ensureRepositoryCollaborator(pipeline, username);
    }
    await save(
      'ORG',
      `PIPELINE#${pipeline.id}`,
      {
        ...pipeline,
        memberGithubLogins,
        members: [...new Set(data.members)],
        releaseManagers: [...new Set(data.releaseManagers)],
        version: data.version + 1,
      },
      data.version,
    );
    await activity(
      pipeline.id,
      user.email,
      'Updated pipeline members and release managers; synchronized configured GitHub repository collaborators.',
    );
    return json({ ok: true, repositoryAccess });
  }
  if (tail === '/active' && method === 'POST') {
    requireReleaseManager(user, pipeline);
    const { active } = z
      .object({ active: z.boolean() })
      .parse(await body(request));
    const owner = randomUUID();
    await lock(pk, owner);
    try {
      await save(
        'ORG',
        `PIPELINE#${pipeline.id}`,
        { ...pipeline, active, version: pipeline.version + 1 },
        pipeline.version,
      );
    } finally {
      await unlock(pk, owner);
    }
    await activity(
      pipeline.id,
      user.email,
      active ? 'Reactivated pipeline.' : 'Deactivated pipeline.',
    );
    return json({ ok: true });
  }
  requireActive(pipeline);
  if (tail === '/hotfix-policy' && method === 'POST') {
    return json(
      await setHotfixPolicy(
        pipeline.id,
        user,
        hotfixPolicySchema.parse(await body(request)),
      ),
    );
  }
  if (tail === '/hotfixes' && method === 'POST') {
    const result = await createHotfix(
      pipeline.id,
      user,
      hotfixSchema.parse(await body(request)),
    );
    return json(result, 201);
  }
  const hotfixMatch = tail.match(
    /^\/hotfixes\/([^/]+)\/(merge|backport|discard|prepare)$/,
  );
  if (hotfixMatch && method === 'POST') {
    const data = z
      .object({
        version: z.number().int().positive(),
        targetIndex: z.number().int().optional(),
      })
      .parse(await body(request));
    if (hotfixMatch[2] === 'prepare')
      return json(
        await prepareHotfix(pipeline.id, hotfixMatch[1], user, data.version),
      );
    if (hotfixMatch[2] === 'merge')
      return json(
        await mergeHotfix(pipeline.id, hotfixMatch[1], user, data.version),
      );
    if (hotfixMatch[2] === 'discard')
      return json(
        await discardHotfix(pipeline.id, hotfixMatch[1], user, data.version),
      );
    if (data.targetIndex === undefined)
      throw new AppError(
        400,
        'Select an earlier stage for hotfix propagation.',
      );
    return json(
      await backportHotfix(
        pipeline.id,
        hotfixMatch[1],
        user,
        data.targetIndex,
        data.version,
      ),
      202,
    );
  }
  if (tail === '/items' && method === 'POST') {
    const { ownerEmail: requestedOwner, ...data } = itemSchema
        .extend({
          ownerEmail: z
            .email()
            .transform((email) => email.toLowerCase())
            .optional(),
          dependencyIds: dependencyIdsSchema.default([]),
        })
        .parse(await body(request)),
      id = randomUUID();
    const ownerEmail = requestedOwner ?? user.email;
    if (ownerEmail !== user.email) {
      requireReleaseManager(user, pipeline);
      if (!pipeline.members.includes(ownerEmail))
        throw new AppError(
          400,
          'The work item owner must be a member of this pipeline.',
        );
    }
    const owner =
      ownerEmail === user.email
        ? user
        : await get<RegisteredUser>('ORG', `USER#${ownerEmail}`);
    const item: WorkItem = {
      ...data,
      id,
      pipelineId: pipeline.id,
      ownerId: owner?.id ?? `invited:${ownerEmail}`,
      ownerEmail,
      branch: branchFor(await nextWorkItemNumber()),
      status: 'creating',
      stageIndex: 0,
      createdAt: now(),
      version: 1,
    };
    if (data.dependencyIds.length)
      validateDependencies(await list<WorkItem>(pk, 'ITEM#'), item);
    await save(pk, `ITEM#${id}`, item);
    try {
      item.branchUrl = demo
        ? undefined
        : await createBranch(pipeline, item.branch);
      item.status = 'in_progress';
    } catch {
      item.status = 'failed';
      item.error =
        'Could not create the GitHub branch. Check integration health, then use Retry branch creation. Existing branches or pull requests require operator inspection.';
    }
    await save(pk, `ITEM#${id}`, { ...item, version: 2 }, 1);
    await activity(
      pipeline.id,
      user.email,
      `${data.key}: ${item.status === 'failed' ? 'branch creation failed' : 'created branch ' + item.branch}${ownerEmail !== user.email ? ' for ' + ownerEmail : ''}.`,
    );
    return json(item, item.status === 'failed' ? 502 : 201);
  }
  const branchRetryMatch = tail.match(/^\/items\/([^/]+)\/retry-branch$/);
  if (branchRetryMatch && method === 'POST') {
    const { version } = z
      .object({ version: z.number().int().positive() })
      .parse(await body(request));
    return json(
      await retryWorkBranch(pipeline.id, branchRetryMatch[1], user, version),
    );
  }
  const ownerMatch = tail.match(/^\/items\/([^/]+)\/owner$/);
  if (ownerMatch && method === 'POST') {
    requireReleaseManager(user, pipeline);
    await reassignWorkItem(
      pipeline.id,
      ownerMatch[1],
      user,
      reassignmentSchema.parse(await body(request)),
    );
    return json({ ok: true, simulated: demo });
  }
  const dependenciesMatch = tail.match(/^\/items\/([^/]+)\/dependencies$/);
  if (dependenciesMatch && method === 'POST') {
    const data = z
      .object({
        dependencyIds: dependencyIdsSchema,
        version: z.number().int().positive(),
      })
      .parse(await body(request));
    const owner = randomUUID();
    await lock(pk, owner, 0);
    try {
      const fresh = await must<Pipeline>('ORG', `PIPELINE#${pipeline.id}`);
      requireActive(fresh);
      const item = await must<WorkItem>(pk, `ITEM#${dependenciesMatch[1]}`);
      if (
        user.role !== 'admin' &&
        !fresh.releaseManagers?.includes(user.email) &&
        item.ownerEmail !== user.email
      )
        throw new AppError(
          403,
          'Only the owner or a release manager can edit dependencies.',
        );
      if (item.version !== data.version)
        throw new AppError(409, 'Data changed. Refresh and retry.');
      if (
        item.stageIndex !== 0 ||
        item.status !== 'in_progress' ||
        item.commitSha
      )
        throw new AppError(
          409,
          'Dependencies can only change before the first development merge.',
        );
      const updated = {
        ...item,
        dependencyIds: data.dependencyIds,
        version: item.version + 1,
      };
      validateDependencies(await list<WorkItem>(pk, 'ITEM#'), updated);
      await save(pk, `ITEM#${item.id}`, updated, item.version);
      await activity(
        pipeline.id,
        user.email,
        `${item.key}: updated dependencies.`,
      );
      return json({ ok: true });
    } finally {
      await unlock(pk, owner, 0);
    }
  }
  const discardMatch = tail.match(/^\/items\/([^/]+)\/discard$/);
  if (discardMatch && method === 'POST') {
    const item = await must<WorkItem>(pk, `ITEM#${discardMatch[1]}`);
    if (
      user.role !== 'admin' &&
      !pipeline.releaseManagers?.includes(user.email) &&
      item.ownerEmail !== user.email
    )
      throw new AppError(
        403,
        'Only the owner or a release manager can discard this item.',
      );
    if (
      item.stageIndex !== 0 ||
      !['creating', 'in_progress', 'failed'].includes(item.status)
    )
      throw new AppError(
        409,
        'Only unmerged work items in development can be discarded.',
      );
    if (item.status === 'creating')
      throw new AppError(409, 'Wait for branch creation to finish.');
    if (!demo) await closeDevelopmentPullRequests(pipeline, item);
    await save(
      pk,
      `ITEM#${item.id}`,
      { ...item, status: 'discarded', version: item.version + 1 },
      item.version,
    );
    await activity(
      pipeline.id,
      user.email,
      `${item.key}: discarded development work item; branch retained.`,
    );
    return json({ ok: true });
  }
  const itemMatch = tail.match(/^\/items\/([^/]+)\/sync$/);
  if (itemMatch && method === 'POST') {
    const owner = randomUUID();
    await lock(pk, owner, 0);
    try {
      requireActive(await must<Pipeline>('ORG', `PIPELINE#${pipeline.id}`));
      const item = await must<WorkItem>(pk, `ITEM#${itemMatch[1]}`);
      if (
        user.role !== 'admin' &&
        !pipeline.releaseManagers?.includes(user.email) &&
        item.ownerEmail !== user.email
      )
        throw new AppError(
          403,
          'Only the work item owner or a release manager can sync it.',
        );
      if (item.stageIndex !== 0 || item.status !== 'in_progress')
        throw new AppError(
          409,
          'Only work items in development can be synced.',
        );
      const { prNumber } = z
        .object({ prNumber: z.number().int().positive() })
        .parse(await body(request));
      orderPromotion(await list<WorkItem>(pk, 'ITEM#'), [item.id], 0);
      const commitSha = demo
        ? 'b'.repeat(40)
        : await mergePullRequest(
            pipeline,
            prNumber,
            pipeline.stages[0].branch,
            item.branch,
          );
      await save(
        pk,
        `ITEM#${item.id}`,
        {
          ...item,
          sourcePr: prNumber,
          commitSha,
          status: 'ready',
          version: item.version + 1,
        },
        item.version,
      );
      await activity(
        pipeline.id,
        user.email,
        `${item.key}: verified merged PR #${prNumber}; ready to promote.`,
      );
      return json({ ok: true });
    } finally {
      await unlock(pk, owner, 0);
    }
  }
  if (tail === '/advance' && method === 'POST') {
    const { itemIds, sourceIndex } = z
      .object({
        itemIds: z.array(z.string()).min(1).max(20),
        sourceIndex: z.number().int(),
      })
      .parse(await body(request));
    return json(await advanceItems(pipeline, user, itemIds, sourceIndex));
  }
  if (tail === '/promotions' && method === 'POST') {
    requireReleaseManager(user, pipeline);
    const { itemIds, targetIndex } = z
      .object({
        itemIds: z.array(z.string()).min(1).max(20),
        targetIndex: z.number().int(),
      })
      .parse(await body(request));
    const items = await Promise.all(
      itemIds.map((id) => must<WorkItem>(pk, `ITEM#${id}`)),
    );
    validateSelection(items, targetIndex, pipeline);
    return json(
      await queuePromotion(pipeline, itemIds, targetIndex, user.email),
      202,
    );
  }

  const promotionMatch = tail.match(
    /^\/promotions\/([^/]+)\/(complete|request-conflict|submit-resolution|cancel|reconcile)$/,
  );
  if (promotionMatch && method === 'POST') {
    await migratePromotionLocks(pk);
    const job = await must<Promotion>(pk, `PROMO#${promotionMatch[1]}`),
      action = promotionMatch[2];
    const items = await Promise.all(
      job.itemIds.map((id) => must<WorkItem>(pk, `ITEM#${id}`)),
    );
    if (action !== 'submit-resolution') requireReleaseManager(user, pipeline);
    if (action === 'request-conflict') {
      if (job.status !== 'conflict' || !job.conflictItemId)
        throw new AppError(409, 'This promotion has no unresolved conflict.');
      if (job.resolutionRequested)
        throw new AppError(409, 'A resolution request has already been sent.');
      const { message } = z
        .object({ message: z.string().trim().min(5).max(2000) })
        .parse(await body(request));
      const item = items.find((i) => i.id === job.conflictItemId)!;
      const conflict: ConflictRequest = {
        id: randomUUID(),
        pipelineId: pipeline.id,
        promotionId: job.id,
        itemId: item.id,
        stageIndex: job.targetIndex,
        assigneeId: item.ownerId,
        assigneeEmail: item.ownerEmail,
        message,
        branch: job.branch,
        status: 'open',
        version: 1,
        createdAt: now(),
      };
      await writeAll([
        { pk, sk: `REQUEST#${conflict.id}`, entity: conflict },
        {
          pk,
          sk: `PROMO#${job.id}`,
          entity: {
            ...job,
            resolutionRequested: true,
            version: job.version + 1,
          },
          expected: job.version,
        },
      ]);
      await activity(
        pipeline.id,
        user.email,
        `Requested ${item.ownerEmail} to resolve ${pipeline.stages[job.targetIndex].name} conflict for ${item.key}.`,
      );
      return json(conflict, 201);
    }
    if (action === 'submit-resolution') {
      if (job.status !== 'conflict')
        throw new AppError(
          409,
          'This promotion is not awaiting conflict resolution.',
        );
      const requests = (await list<ConflictRequest>(pk, 'REQUEST#')).filter(
        (r) => r.promotionId === job.id && r.status === 'open',
      );
      if (
        user.role !== 'admin' &&
        !requests.some((r) => r.assigneeEmail === user.email)
      )
        throw new AppError(
          403,
          'Only the assigned developer or an administrator can submit a resolution.',
        );
      let prNumber = 42,
        prUrl: string | undefined;
      if (!demo) {
        const gh = await installation(pipeline),
          repo = repoArgs(pipeline);
        const existing = await gh.pulls.list({
          ...repo,
          state: 'open',
          head: `${repo.owner}:${job.branch}`,
          base: pipeline.stages[job.targetIndex].branch,
        });
        const pr =
          existing.data[0] ??
          (
            await gh.pulls.create({
              ...repo,
              head: job.branch,
              base: pipeline.stages[job.targetIndex].branch,
              title: `Resolve promotion: ${items.map((i) => i.key).join(', ')}`,
              body: `Conflict resolution submitted by ${user.email}. Review the full diff, verify all selected work items are present, and require CI checks before squash merging.`,
            })
          ).data;
        prNumber = pr.number;
        prUrl = pr.html_url;
      }
      await save(
        pk,
        `PROMO#${job.id}`,
        {
          ...job,
          status: 'awaiting_merge',
          prNumber,
          prUrl,
          version: job.version + 1,
        },
        job.version,
      );
      await activity(
        pipeline.id,
        user.email,
        'Submitted conflict resolution for GitHub review.',
      );
      return json({ ok: true });
    }
    if (action === 'complete') {
      await mergePromotion(pipeline, job.id, user.email);
      return json({ ok: true });
    }

    if (action === 'reconcile') {
      if (!['running', 'queued'].includes(job.status))
        throw new AppError(
          409,
          'Only queued or running jobs need worker reconciliation.',
        );
      if (!job.buildId)
        throw new AppError(
          409,
          'Build ID unavailable. Find the build by PIPELINE_ID/PROMOTION_ID in CodeBuild. See the recovery instructions before releasing the lock.',
        );
      if ((await promotionOwner(pk, job)) !== job.id)
        throw new AppError(409, 'Promotion lock changed. Refresh and retry.');
      const state = await stoppedWorker(job);
      const status = state.state;
      if (!['FAILED', 'FAULT', 'STOPPED', 'TIMED_OUT'].includes(status))
        throw new AppError(
          409,
          'Worker succeeded without a terminal app state. Inspect Worker recovery and use the recovery helper before continuing.',
        );
      await save(
        pk,
        `PROMO#${job.id}`,
        {
          ...job,
          status: 'failed',
          error: `Worker ended: ${status}. Inspect CodeBuild logs.`,
          version: job.version + 1,
        },
        job.version,
      );
      return json({ ok: true });
    }
    if (action === 'cancel') {
      if (!['conflict', 'awaiting_merge', 'failed'].includes(job.status))
        throw new AppError(
          409,
          'Wait for the worker to finish or reconcile it first.',
        );
      if ((await promotionOwner(pk, job)) !== job.id)
        throw new AppError(409, 'Promotion lock changed. Refresh and retry.');
      await stoppedWorker(job);
      if (!demo) {
        const gh = await installation(pipeline),
          repo = repoArgs(pipeline);
        // Discover a PR even when a worker crashed between creating it and saving its number.
        const prs = await gh.paginate(gh.pulls.list, {
          ...repo,
          state: 'all',
          head: `${repo.owner}:${job.branch}`,
          base: pipeline.stages[job.targetIndex].branch,
          per_page: 100,
        });
        for (const summary of prs) {
          const { data: pr } = await gh.pulls.get({
            ...repo,
            pull_number: summary.number,
          });
          if (pr.merged)
            throw new AppError(
              409,
              'This PR was merged. Reconcile its saved PR number/status and complete the promotion; see the recovery guide.',
            );
          if (pr.state === 'open') {
            await gh.pulls.update({
              ...repo,
              pull_number: pr.number,
              state: 'closed',
            });
            const closed = await gh.pulls.get({
              ...repo,
              pull_number: pr.number,
            });
            if (closed.data.merged)
              throw new AppError(
                409,
                'The PR was merged during cancellation. Complete or recover the promotion instead.',
              );
          }
        }
      }
      const requests = (await list<ConflictRequest>(pk, 'REQUEST#')).filter(
        (r) => r.promotionId === job.id && r.status === 'open',
      );
      await writeAll(
        [
          {
            pk,
            sk: `PROMO#${job.id}`,
            entity: {
              ...job,
              status: 'failed',
              error: 'Canceled by administrator.',
              version: job.version + 1,
            },
            expected: job.version,
          },
          ...requests.map((r) => ({
            pk,
            sk: `REQUEST#${r.id}`,
            entity: {
              ...r,
              status: 'resolved' as const,
              version: r.version + 1,
            },
            expected: r.version,
          })),
        ],
        undefined,
        [],
        { release: promotionClaims(pk, job) },
      );
      await activity(pipeline.id, user.email, 'Canceled promotion.');
      return json({ ok: true });
    }
  }
  throw new AppError(404, 'Route not found.');
}
export function checkOrigin(request: Request) {
  if (request.headers.get('origin') !== new URL(process.env.APP_URL!).origin)
    throw new AppError(403, 'Request origin is not allowed.');
  if (!request.headers.get('content-type')?.startsWith('application/json'))
    throw new AppError(415, 'Use application/json.');
}
async function respond(request: Request) {
  try {
    return await handle(request);
  } catch (e: any) {
    if (e instanceof AppError) return json({ error: e.message }, e.status);
    if (e instanceof ZodError)
      return json(
        {
          error: e.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; '),
        },
        400,
      );
    console.error('Request failed', { type: e.name, status: e.status });
    return json(
      {
        error:
          'The operation failed. Check the application logs and GitHub App permissions.',
      },
      500,
    );
  }
}

// A reset must not race a suspended local mutation or return a partially reset board.
// Production requests retain their normal concurrency and durable locking.
let demoRequests: Promise<unknown> = Promise.resolve();
export function api(request: Request): Promise<Response> {
  if (!demo) return respond(request);
  const result = demoRequests.then(() => respond(request));
  demoRequests = result.catch(() => {});
  return result;
}
