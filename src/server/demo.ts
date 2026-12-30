import { branchFor, AppError } from './domain.js';
import { demo } from './config.js';
import { get, replaceDemoState, type Write } from './store.js';
import type {
  Activity,
  ConflictRequest,
  Pipeline,
  Promotion,
  WorkItem,
} from '../shared/types.js';
import type { DemoScenario } from '../shared/demo.js';

const createdAt = '2026-01-01T09:00:00.000Z';
let scenario: DemoScenario = 'overview';
export function currentDemoScenario() {
  return scenario;
}

export function resetDemo(next: DemoScenario) {
  if (!demo) throw new AppError(404, 'Route not found.');
  const pipeline: Pipeline = {
    id: 'demo',
    name: 'Customer platform',
    repository: 'acme/customer-platform',
    installationId: 12345,
    members: ['developer@example.com', 'admin@example.com'],
    active: true,
    version: 1,
    createdAt,
    stages: [
      { name: 'Integration', branch: 'integration' },
      { name: 'UAT', branch: 'uat' },
      { name: 'Staging', branch: 'staging' },
      { name: 'Production', branch: 'main' },
    ],
  };
  const examples: Pick<
    WorkItem,
    'key' | 'title' | 'type' | 'stageIndex' | 'status'
  >[] =
    next === 'overview'
      ? [
          {
            key: 'WI-101',
            title: 'Add customer activity timeline',
            type: 'feature',
            stageIndex: 0,
            status: 'ready',
          },
          {
            key: 'WI-102',
            title: 'Fix invoice rounding',
            type: 'bug',
            stageIndex: 0,
            status: 'in_progress',
          },
          {
            key: 'WI-103',
            title: 'Update account settings',
            type: 'feature',
            stageIndex: 1,
            status: 'ready',
          },
          {
            key: 'WI-104',
            title: 'Improve search performance',
            type: 'task',
            stageIndex: 2,
            status: 'ready',
          },
        ]
      : next === 'conflict'
        ? [
            {
              key: 'WI-401',
              title: 'Resolve conflicting invoice calculation',
              type: 'bug',
              stageIndex: 0,
              status: 'ready',
            },
          ]
        : [
            {
              key: next === 'selective' ? 'WI-201' : 'WI-301',
              title: 'Add customer activity timeline',
              type: 'feature',
              stageIndex: 0,
              status: 'ready',
            },
            {
              key: next === 'selective' ? 'WI-202' : 'WI-302',
              title: 'Fix invoice rounding',
              type: 'bug',
              stageIndex: 0,
              status: 'ready',
            },
            {
              key: next === 'selective' ? 'WI-203' : 'WI-303',
              title: 'Hold account settings for a later release',
              type: 'feature',
              stageIndex: 0,
              status: 'ready',
            },
          ];
  const items: WorkItem[] = examples.map((example, i) => ({
    ...example,
    id: `demo-${i}`,
    pipelineId: 'demo',
    ownerId: 'demo-dev',
    ownerEmail: 'developer@example.com',
    branch: branchFor(i + 1),
    commitSha:
      example.status === 'ready'
        ? String(next === 'grouped' && i === 1 ? 1 : i + 1).repeat(40)
        : undefined,
    createdAt,
    version: 1,
  }));
  const writes: Write[] = [
    { pk: 'ORG', sk: 'PIPELINE#demo', entity: pipeline },
    {
      pk: 'ORG',
      sk: 'USER#developer@example.com',
      entity: {
        id: 'demo-dev',
        email: 'developer@example.com',
        name: 'Alex Morgan',
        role: 'developer',
        version: 1,
      },
    },
    ...items.map((item) => ({
      pk: 'P#demo',
      sk: `ITEM#${item.id}`,
      entity: item,
    })),
  ];
  let promotionLock: string | undefined;
  if (next === 'conflict') {
    promotionLock = 'demo-conflict';
    const job: Promotion = {
      id: promotionLock,
      pipelineId: 'demo',
      itemIds: [items[0].id],
      targetIndex: 1,
      requestedBy: 'admin@example.com',
      branch: 'promotion/demo-conflict',
      status: 'conflict',
      conflictItemId: items[0].id,
      conflictFiles: ['src/invoice.ts'],
      remainingShas: [items[0].commitSha!],
      resolutionRequested: true,
      error:
        'Simulated conflict in src/invoice.ts. No GitHub or AWS operations were performed.',
      createdAt,
      version: 1,
    };
    const request: ConflictRequest = {
      id: 'demo-request',
      pipelineId: 'demo',
      promotionId: job.id,
      itemId: items[0].id,
      stageIndex: 1,
      assigneeId: 'demo-dev',
      assigneeEmail: 'developer@example.com',
      message:
        'Simulated handoff: reconcile the invoice calculation with UAT. Choose Submit resolution to simulate the completed fix and prepare PR review.',
      branch: job.branch,
      status: 'open',
      createdAt,
      version: 1,
    };
    const event: Activity = {
      id: 'demo-conflict-assigned',
      pipelineId: 'demo',
      actor: 'admin@example.com',
      message:
        'Simulated UAT conflict for WI-401 assigned to developer@example.com.',
      createdAt,
      version: 1,
    };
    writes.push(
      { pk: 'P#demo', sk: `PROMO#${job.id}`, entity: job },
      { pk: 'P#demo', sk: `REQUEST#${request.id}`, entity: request },
      { pk: 'P#demo', sk: `EVENT#${createdAt}#${event.id}`, entity: event },
    );
  }
  replaceDemoState(writes, items.length, promotionLock);
  scenario = next;
}

export async function seed() {
  if (!(await get('ORG', 'PIPELINE#demo'))) resetDemo('overview');
}
