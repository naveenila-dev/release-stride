export type User = {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'developer';
};
export type MemberCandidate = {
  email: string;
  githubLogin: string;
  name: string;
};
export type RepositoryCollaborator = MemberCandidate & {
  id: number;
  repositoryRole: string;
  profileUnavailable?: boolean;
};
export type CollaboratorPage = {
  collaborators: RepositoryCollaborator[];
  nextPage: number | null;
};
export type Stage = { name: string; branch: string };
export type Pipeline = {
  id: string;
  name: string;
  repository: string;
  installationId: number;
  stages: Stage[];
  members: string[];
  memberGithubLogins?: Record<string, string>;
  hotfixPolicy?: {
    enabled: boolean;
    reason: string;
    approvedBy: string;
    approvedAt: string;
  };
  releaseManagers?: string[];
  active: boolean;
  version: number;
  createdAt: string;
};
export type RepositorySetup = Pick<
  Pipeline,
  'repository' | 'installationId' | 'stages'
>;
export type RepositorySetupPreview = {
  simulated: boolean;
  branches: { branch: string; sourceBranch: string | null }[];
};
export type WorkItem = {
  id: string;
  pipelineId: string;
  key: string;
  title: string;
  type: 'feature' | 'bug' | 'task';
  ownerId: string;
  ownerEmail: string;
  branch: string;
  branchUrl?: string;
  status:
    'creating' | 'in_progress' | 'ready' | 'conflict' | 'failed' | 'discarded';
  stageIndex: number;
  sourcePr?: number;
  commitSha?: string;
  error?: string;
  createdAt: string;
  version: number;
  dependencyIds?: string[];
  hotfix?: {
    reason: string;
    requestedBy: string;
    policyApprovedBy: string;
    policyApprovedAt: string;
    baselineSha?: string;
    productionSha?: string;
    appliedStages: Record<
      string,
      { sha: string; prNumber: number; mergedAt: string }
    >;
  };
};
export type Promotion = {
  kind?: 'hotfix_backport';
  sourceSha?: string;
  id: string;
  pipelineId: string;
  itemIds: string[];
  targetIndex: number;
  status:
    | 'queued'
    | 'running'
    | 'awaiting_merge'
    | 'conflict'
    | 'completed'
    | 'failed';
  requestedBy: string;
  branch: string;
  createdAt: string;
  version: number;
  lastProgressAt?: string;
  progress?: string;
  baseSha?: string;
  headSha?: string;
  prNumber?: number;
  prUrl?: string;
  buildId?: string;
  itemCommits?: Record<string, string>;
  error?: string;
  conflictFiles?: string[];
  conflictItemId?: string;
  remainingShas?: string[];
  resolutionRequested?: boolean;
};
export type ConflictRequest = {
  id: string;
  pipelineId: string;
  promotionId: string;
  itemId: string;
  stageIndex: number;
  assigneeId: string;
  assigneeEmail: string;
  message: string;
  branch: string;
  status: 'open' | 'resolved';
  createdAt: string;
  version: number;
};
export type Activity = {
  id: string;
  pipelineId: string;
  actor: string;
  message: string;
  createdAt: string;
  version: number;
};
export type RegisteredUser = User & {
  version: number;
  pendingSignIn?: boolean;
  disabled?: boolean;
  sessionVersion?: number;
};
export type UserDirectoryEntry = RegisteredUser & { bootstrapAdmin?: boolean };
export type UserAccessAction =
  'disable' | 'enable' | 'revoke-sessions' | 'revoke-admin';
export type Organization = { name: string; logoUrl: string; version: number };
export type GithubAlert = {
  key: string;
  kind: 'pr_closed' | 'pr_invalid' | 'branch_deleted' | 'branch_moved';
  message: string;
  createdAt: string;
  acknowledgedAt?: string;
};
export type GithubState = {
  heads: Record<string, string>;
  alerts: GithubAlert[];
  checkedAt: string;
  version: number;
};
export type WebhookObservation = {
  receiptId: string;
  event: 'push' | 'pull_request' | 'delete';
  receivedAt: string;
  outcome: 'processing' | 'processed' | 'failed';
  finishedAt?: string;
  version: number;
};
export type QueuedWebhook = {
  pipelineId: string;
  deliveryId: string;
  event: WebhookObservation['event'];
  receivedAt: string;
  repository: string;
  installationId: number;
  payloadHash: string;
  push?: {
    branch: string;
    deleted: boolean;
    before?: string;
    forced?: boolean;
  };
};
export type WebhookDeliverySummary = {
  deliveryId: string;
  event: WebhookObservation['event'];
  receivedAt: string;
  updatedAt: string;
  status: 'queued' | 'processing' | 'processed' | 'failed' | 'skipped';
  attempts: number;
  version: number;
};
export type WebhookDeliveryRecord = WebhookDeliverySummary & {
  envelope: QueuedWebhook;
  expiresAt: number;
};
export type WebhookDeliveryHistory = {
  simulated: boolean;
  deliveries: WebhookDeliverySummary[];
};
export type IntegrationHealth = {
  simulated: boolean;
  checkedAt: string;
  checks: {
    id: string;
    title: string;
    status: 'passed' | 'failed' | 'warning' | 'unknown';
    detail: string;
  }[];
  webhook: Pick<
    WebhookObservation,
    'event' | 'receivedAt' | 'outcome' | 'finishedAt'
  > | null;
  reconciliation: { checkedAt: string | null; unacknowledgedAlerts: number };
};
export type RecordEntity =
  | WebhookDeliveryRecord
  | WebhookObservation
  | GithubState
  | RegisteredUser
  | Organization
  | Pipeline
  | WorkItem
  | Promotion
  | ConflictRequest
  | Activity;
export type Board = {
  pipeline: Pipeline;
  items: WorkItem[];
  promotions: Promotion[];
  requests: ConflictRequest[];
  activity: Activity[];
  github?: GithubState;
};
export type PromotionReadiness = {
  prNumber: number;
  prUrl: string;
  headSha: string;
  checkedAt: string;
  simulated: boolean;
  state: string;
  reviewDecision: string | null;
  mergeState: string;
  actions: string[];
  checks: {
    name: string;
    state: 'passed' | 'failed' | 'pending' | 'unknown';
    detail: string;
    url: string | null;
  }[];
  checksTruncated: boolean;
};
export type DeploymentTracking = {
  simulated: boolean;
  checkedAt: string;
  stageIndex: number;
  branch: string;
  headSha: string;
  commitUrl: string;
  partial: boolean;
  warnings: string[];
  deployments: {
    id: number;
    environment: string;
    sha: string;
    createdAt: string;
    state:
      'deploying' | 'deployed' | 'deployment_failed' | 'inactive' | 'unknown';
    detail: string;
    logUrl: string | null;
    environmentUrl: string | null;
  }[];
  workflows: {
    id: number;
    name: string;
    sha: string;
    state: string;
    url: string;
  }[];
};
export type OnboardingStep = {
  id: string;
  title: string;
  complete: boolean;
  detail: string;
  effect: string;
};
export type SignInSetup = {
  providers: {
    id: 'google' | 'github';
    name: string;
    state: 'missing' | 'incomplete' | 'present' | 'simulated';
    detail: string;
  }[];
  origin: {
    state: 'missing' | 'matching' | 'mismatch' | 'simulated';
    detail: string;
  };
  guidance: string[];
};
export type Onboarding = {
  simulated: boolean;
  checkedAt: string;
  pipeline: { id: string; name: string; active: boolean } | null;
  steps: OnboardingStep[];
  manualChecks: string[];
  callbacks: { google: string; github: string; webhook: string };
  signIn: SignInSetup;
};

export type WorkerRecovery = {
  simulated: boolean;
  checkedAt: string;
  lockOwner: string | null;
  promotion: {
    id: string;
    status: Promotion['status'];
    requestedBy: string;
    createdAt: string;
    lastProgressAt?: string;
    progress?: string;
  } | null;
  worker: {
    state: string;
    phase?: string;
    terminal: boolean;
    buildId?: string;
    startedAt?: string;
    endedAt?: string;
    logsUrl?: string;
    lastUpdateAt?: string;
  };
  canReconcile: boolean;
  canCancel: boolean;
  guidance: string[];
};
export interface AppInstallationGuide {
  simulated: boolean;
  installationUrl: string | null;
}
