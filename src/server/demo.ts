import { branchFor } from './domain.js';
import { get, nextWorkItemNumber, save } from './store.js';
import type { Pipeline, WorkItem } from '../shared/types.js';
let seeded = false;
export async function seed() {
  if (seeded) return; seeded = true;
  if (await get('ORG', 'PIPELINE#demo')) return;
  await save('ORG', 'USER#developer@example.com', { id: 'demo-dev', email: 'developer@example.com', name: 'Alex Morgan', role: 'developer', version: 1 });
  const pipeline: Pipeline = { id: 'demo', name: 'Customer platform', repository: 'acme/customer-platform', installationId: 12345, members: ['developer@example.com', 'admin@example.com'], active: true, version: 1, createdAt: new Date().toISOString(), stages: [{ name: 'Integration', branch: 'integration' }, { name: 'UAT', branch: 'uat' }, { name: 'Staging', branch: 'staging' }, { name: 'Production', branch: 'main' }] };
  await save('ORG', 'PIPELINE#demo', pipeline);
  const examples = [{ key: 'WI-101', title: 'Add customer activity timeline', type: 'feature', stageIndex: 0, status: 'ready' }, { key: 'WI-102', title: 'Fix invoice rounding', type: 'bug', stageIndex: 0, status: 'in_progress' }, { key: 'WI-103', title: 'Update account settings', type: 'feature', stageIndex: 1, status: 'ready' }, { key: 'WI-104', title: 'Improve search performance', type: 'task', stageIndex: 2, status: 'ready' }] as const;
  for (const [i, e] of examples.entries()) {
    const item: WorkItem = { ...e, id: `demo-${i}`, pipelineId: 'demo', ownerId: 'demo-dev', ownerEmail: 'developer@example.com', branch: branchFor(await nextWorkItemNumber()), commitSha: e.status === 'ready' ? 'a'.repeat(40) : undefined, createdAt: new Date().toISOString(), version: 1 };
    await save('P#demo', `ITEM#${item.id}`, item);
  }
}
