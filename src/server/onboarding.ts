import type { Board, Onboarding, WorkItem } from '../shared/types.js';
import type { Config } from './config.js';
import { signInSetup } from './sign-in-setup.js';

// This is a read-only summary of local evidence, not a provider health check.
export function onboarding(
  c: Config,
  board: Board | null,
  appUrl: string,
  simulated: boolean,
): Onboarding {
  const origin = new URL(appUrl).origin;
  const items =
    board?.items.filter(
      (item) =>
        !item.hotfix &&
        !['creating', 'failed', 'discarded'].includes(item.status),
    ) ?? [];
  const hasPr = (item: WorkItem) =>
    Number.isInteger(item.sourcePr) && item.sourcePr! > 0;
  const merged = (item: WorkItem) =>
    hasPr(item) &&
    !!item.commitSha &&
    ['ready', 'conflict'].includes(item.status);
  const promoted =
    board?.promotions.some(
      (job) =>
        job.status === 'completed' &&
        job.targetIndex > 0 &&
        job.itemIds.some((id) =>
          items.some((item) => item.id === id && merged(item)),
        ),
    ) ?? false;
  const signIn = signInSetup(c, origin, simulated);
  const signInConfigured = signIn.providers.some(
    (provider) => provider.state === 'present',
  );
  const callbacksMatch = c.appUrl === origin;
  return {
    simulated,
    checkedAt: new Date().toISOString(),
    signIn,
    pipeline: board
      ? {
          id: board.pipeline.id,
          name: board.pipeline.name,
          active: board.pipeline.active,
        }
      : null,
    callbacks: {
      google: `${origin}/api/auth/callback/google`,
      github: `${origin}/api/auth/callback/github`,
      webhook: `${origin}/api/webhooks/github`,
    },
    steps: [
      {
        id: 'sign-in',
        title: 'Configure sign-in',
        complete: !simulated && signInConfigured && callbacksMatch,
        detail: simulated
          ? 'Demo authentication bypasses provider setup. Configure a provider for a real installation.'
          : signInConfigured && callbacksMatch
            ? 'A complete sign-in credential pair and matching app origin are configured. Verify the callback in the provider console and test a fresh sign-in.'
            : 'Set a complete Google or GitHub OAuth credential pair and the deployed appUrl in Secrets Manager. Use the callback URLs below; sign in with your verified administrator email.',
        effect:
          'Read-only here. Provider registration and secret editing are manual; app installation creates AWS resources.',
      },
      {
        id: 'repository-access',
        title: 'Configure GitHub repository access',
        complete:
          !simulated &&
          !!(c.githubAppId && c.githubPrivateKey && c.githubWebhookSecret),
        detail: simulated
          ? 'Repository access is simulated. No GitHub App is contacted.'
          : 'For a new App, run npm run register:github from your installation checkout to preview setup; add --apply to review creation in GitHub and save credentials. Use --organization YOUR_ORG for organization repositories. Existing Apps use the manual setup guide. Install the App on your disposable repository, then use Find App installation in New pipeline. Credential presence does not prove installation permissions or delivery.',
        effect:
          'The registration helper creates a GitHub App and saves credentials in AWS after approval. Installing the App manually grants its selected repository permissions; sign-in remains separate.',
      },
      {
        id: 'pipeline',
        title: 'Create or select your first pipeline',
        complete: !!board,
        detail: board
          ? `Selected ${board.pipeline.name}. ${board.pipeline.active ? 'Continue with a disposable repository for your first release.' : 'Reactivate in Pipeline details before continuing.'}`
          : 'Choose + New pipeline. Enter owner/repository, find the App installation (or enter its ID), and add members and at least two ordered stages. Use Check repository and stages to preview the branch plan before saving. The final branch must already exist.',
        effect:
          'New pipeline saves app state and creates missing GitHub stage branches; existing branches are preserved.',
      },
      {
        id: 'work-item',
        title: 'Create your first work item',
        complete: items.length > 0,
        detail:
          'Choose + New work item (or + in In Progress), enter a reference key and title, and select the owner. Copy its generated branch name from the card.',
        effect:
          'Creates a GitHub work branch from the first stage and records the work item.',
      },
      {
        id: 'development-pr',
        title: 'Push a change and find its development PR',
        complete: items.some(hasPr),
        detail:
          'Fetch and check out the copied branch, commit a small change, then git push. In a live installation, confirm the signed push delivery returned 202 in GitHub App Recent deliveries, then check Durable webhook deliveries in integration health for processed status. A 202 confirms queue acceptance only. View Pull Request on the card. A recorded PR can also come from reconciliation; it does not prove webhook delivery.',
        effect:
          'Your push changes GitHub; the webhook opens a development PR when new commits exist.',
      },
      {
        id: 'development-merge',
        title: 'Review and merge into the first stage',
        complete: items.some(merged),
        detail:
          'Complete GitHub reviews and required CI checks. Choose Promote to next stage on the development card or Promote selected to squash merge into the first stage and prepare the next PR.',
        effect:
          'Merges the development PR and starts an AWS Git worker to prepare the next stage PR.',
      },
      {
        id: 'promotion',
        title: 'Complete your first stage promotion',
        complete: promoted,
        detail:
          'As admin or release manager, open Promotions. Review the prepared PR, satisfy GitHub checks, then choose Merge & promote. Check Pipeline board and Activity history for the recorded advancement.',
        effect:
          'Squash merges the promotion PR. A following stage starts another worker. Git progress does not establish a successful deployment.',
      },
    ],
    manualChecks: [
      'Sign-in: verify callback URLs, consent/audience settings, and a verified email admitted as administrator. User sign-in does not grant repository access.',
      'Repository: enable squash merging only. Keep PR reviews, required CI checks, and branch protections enabled on every stage; do not add the GitHub App to bypass lists.',
      'GitHub App: verify the selected installation, repository permissions, Push/Pull request/Branch or tag deletion subscriptions, and a successful signed push delivery in Recent deliveries.',
      'The example CI checks code only. Configure application deployment and environment approvals separately; a merged branch is not a deployed application.',
    ],
  };
}
