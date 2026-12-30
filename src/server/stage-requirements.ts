import type { IntegrationHealth, Pipeline } from '../shared/types.js';
import { installation, repoArgs } from './github.js';

type ClassicEvidence = {
  reviews: number | null;
  checks: boolean | null;
  codeOwners: boolean | null;
  staleReviews: boolean | null;
  lastPush: boolean | null;
  conversationResolution: boolean | null;
};
type RuleEvidence = ClassicEvidence & { workflows: boolean | null };
type Check = IntegrationHealth['checks'][number];
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const count = (value: unknown) =>
  Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null;
const flag = (value: unknown) => (typeof value === 'boolean' ? value : null);
const nonempty = (value: unknown) =>
  typeof value === 'string' && value.trim().length > 0;
function entriesEvidence(
  value: unknown,
  valid: (entry: Record<string, unknown>) => boolean,
): boolean | null {
  if (!Array.isArray(value)) return null;
  if (value.some((entry) => object(entry) && valid(entry))) return true;
  return value.length === 0 ? false : null;
}

const namedChecks = (value: unknown) =>
  entriesEvidence(value, (entry) => nonempty(entry.context));
const workflowEntries = (value: unknown) =>
  entriesEvidence(
    value,
    (entry) => nonempty(entry.path) && (count(entry.repository_id) ?? 0) > 0,
  );

function classicEvidence(data: unknown): ClassicEvidence | undefined {
  if (!object(data) || typeof data.url !== 'string') return undefined;
  const reviews = data.required_pull_request_reviews;
  const checks = data.required_status_checks;
  const conversationResolution = data.required_conversation_resolution;
  const contexts =
    object(checks) && Array.isArray(checks.contexts) ? checks.contexts : null;
  const named = object(checks) ? namedChecks(checks.checks) : null;
  let requiredChecks: boolean | null = null;
  if (checks == null) requiredChecks = false;
  else if (
    named === true ||
    contexts?.some((value) => typeof value === 'string' && value.trim())
  )
    requiredChecks = true;
  else if (object(checks)) {
    // An empty legacy list must not hide a malformed modern list (or vice
    // versa). Either valid representation can still supply positive evidence.
    const legacyAbsent =
      checks.contexts === undefined || contexts?.length === 0;
    const modernAbsent = checks.checks === undefined || named === false;
    if (legacyAbsent && modernAbsent && (contexts || named === false))
      requiredChecks = false;
  }
  return {
    reviews:
      reviews == null
        ? 0
        : object(reviews)
          ? count(reviews.required_approving_review_count)
          : null,
    checks: requiredChecks,
    codeOwners:
      reviews == null
        ? false
        : object(reviews)
          ? flag(reviews.require_code_owner_reviews)
          : null,
    staleReviews:
      reviews == null
        ? false
        : object(reviews)
          ? flag(reviews.dismiss_stale_reviews)
          : null,
    lastPush:
      reviews == null
        ? false
        : object(reviews)
          ? flag(reviews.require_last_push_approval)
          : null,
    conversationResolution: object(conversationResolution)
      ? flag(conversationResolution.enabled)
      : null,
  };
}

function combineFlags(
  previous: boolean | null,
  next: boolean | null,
): boolean | null {
  if (previous === true || next === true) return true;
  return previous === false && next === false ? false : null;
}

function ruleEvidence(data: unknown, link: unknown): RuleEvidence | undefined {
  if (!Array.isArray(data)) return undefined;
  // One bounded page. Even a missing Link header must not make a full page
  // look exhaustive. Positive evidence remains useful on a partial page.
  const complete =
    data.length < 100 &&
    !(typeof link === 'string' && /rel="?next"?/.test(link));
  let reviews: number | null = complete ? 0 : null,
    checks: boolean | null = complete ? false : null;
  let codeOwners: boolean | null = checks,
    workflows: boolean | null = checks;
  let staleReviews: boolean | null = checks,
    lastPush: boolean | null = checks;
  let conversationResolution: boolean | null = checks;
  for (const rule of data) {
    if (!object(rule) || !nonempty(rule.type)) {
      if (!reviews) reviews = null;
      checks = combineFlags(checks, null);
      codeOwners = combineFlags(codeOwners, null);
      workflows = combineFlags(workflows, null);
      staleReviews = combineFlags(staleReviews, null);
      lastPush = combineFlags(lastPush, null);
      conversationResolution = combineFlags(conversationResolution, null);
      continue;
    }
    const parameters = object(rule.parameters) ? rule.parameters : undefined;
    if (rule.type === 'pull_request') {
      const value = count(parameters?.required_approving_review_count);
      if (value !== null && value > (reviews ?? 0)) reviews = value;
      else if (value === null && !reviews) reviews = null;
      codeOwners = combineFlags(
        codeOwners,
        flag(parameters?.require_code_owner_review),
      );
      staleReviews = combineFlags(
        staleReviews,
        flag(parameters?.dismiss_stale_reviews_on_push),
      );
      lastPush = combineFlags(
        lastPush,
        flag(parameters?.require_last_push_approval),
      );
      conversationResolution = combineFlags(
        conversationResolution,
        flag(parameters?.required_review_thread_resolution),
      );
    }
    if (rule.type === 'required_status_checks') {
      checks = combineFlags(
        checks,
        namedChecks(parameters?.required_status_checks),
      );
    }
    if (rule.type === 'workflows') {
      workflows = combineFlags(
        workflows,
        workflowEntries(parameters?.workflows),
      );
    }
  }
  return {
    reviews,
    checks,
    codeOwners,
    workflows,
    staleReviews,
    lastPush,
    conversationResolution,
  };
}

export function requirementChecks(
  index: number,
  classic?: ClassicEvidence,
  rules?: RuleEvidence,
): Check[] {
  const suffix =
    'Inspect branch protection and active rulesets in GitHub for bypass permissions and other merge requirements. Keep the App out of bypass lists and refresh after changes.';
  const incomplete =
    'Requirement inspection is incomplete or unavailable. Verify repository and stage access, Administration read and Metadata read permissions, GitHub availability and rate limits, then retry. A missing protection response (including 404), malformed data or partial rules page cannot establish absence.';
  const reviewCount = Math.max(classic?.reviews ?? 0, rules?.reviews ?? 0);
  const source = (fromClassic: boolean) =>
    fromClassic ? 'classic branch protection' : 'active branch rules';
  function row(
    kind: string,
    label: string,
    evidence: boolean | null,
    observed: string,
    absent: string,
    unknown = incomplete,
  ): Check {
    const detail =
      evidence === true ? observed : evidence === false ? absent : unknown;
    return {
      id: `branch-${kind}-${index + 1}`,
      title: `Stage ${index + 1} ${label}`,
      status:
        evidence === true
          ? 'passed'
          : evidence === false
            ? 'warning'
            : 'unknown',
      detail: `${detail} ${suffix}`,
    };
  }
  return [
    row(
      'reviews',
      'approving reviews',
      reviewCount > 0
        ? true
        : combineFlags(
            classic?.reviews === 0 ? false : null,
            rules?.reviews === 0 ? false : null,
          ),
      `At least ${reviewCount} approving review(s) required by ${source(classic?.reviews === reviewCount)}. Other review requirements may also apply.`,
      'No positive approving-review count observed in classic protection or active branch rules. Ask a repository administrator to require approving reviews.',
    ),
    row(
      'checks',
      'required status checks',
      combineFlags(classic?.checks ?? null, rules?.checks ?? null),
      `Named required status checks observed in ${source(classic?.checks === true)}.`,
      'No named required status checks observed in classic protection or active branch rules. Ask a repository administrator to review CI requirements.',
    ),
    row(
      'code-owners',
      'code-owner approvals',
      combineFlags(classic?.codeOwners ?? null, rules?.codeOwners ?? null),
      `Code-owner approval is required by ${source(classic?.codeOwners === true)} for pull requests that change files with designated code owners. Review the target branch’s CODEOWNERS file in GitHub to see which changes it covers.`,
      'No code-owner approval requirement observed in classic protection or active branch rules. Check whether your repository policy calls for code-owner approval.',
    ),
    row(
      'stale-reviews',
      'stale-review dismissal',
      combineFlags(classic?.staleReviews ?? null, rules?.staleReviews ?? null),
      `Stale approving reviews are dismissed after new reviewable commits by ${source(classic?.staleReviews === true)}. This setting does not establish a positive required approval count; inspect approving reviews separately.`,
      'No stale-review dismissal observed in classic protection or active branch rules. Ask a repository administrator to review whether approvals should be dismissed after code changes. Latest-push approval is a separate setting.',
    ),
    row(
      'last-push',
      'latest-push approval',
      combineFlags(classic?.lastPush ?? null, rules?.lastPush ?? null),
      `Approval of the most recent reviewable push by someone other than its pusher is required by ${source(classic?.lastPush === true)}. This does not mean every previous approval is dismissed or that the current PR is approved.`,
      'No latest-push approval requirement observed in classic protection or active branch rules. Ask a repository administrator to review whether the latest reviewable push should need another person’s approval. Stale-review dismissal is a separate setting.',
    ),
    row(
      'conversation-resolution',
      'required conversation resolution',
      combineFlags(
        classic?.conversationResolution ?? null,
        rules?.conversationResolution ?? null,
      ),
      `Code review conversations must be resolved before merging under ${source(classic?.conversationResolution === true)}. Check the pull request in GitHub for unresolved conversations.`,
      'No conversation resolution requirement observed in classic protection or active branch rules. Ask a repository administrator to review whether unresolved conversations should block merging.',
    ),
    row(
      'workflows',
      'required workflows',
      rules?.workflows ?? null,
      'Required workflows observed in active branch rules. Review the applicable rulesets and workflow results in GitHub before promoting.',
      'No required workflows observed in active branch rules. Review the required status checks result for checks enforced separately.',
      'Workflow rule inspection is incomplete or unavailable. Verify repository and stage access, Metadata read permission, GitHub availability and rate limits, then retry. Malformed data or a partial rules page cannot establish absence.',
    ),
  ];
}

export async function stageRequirements(
  gh: Awaited<ReturnType<typeof installation>>,
  pipeline: Pipeline,
  verified: boolean[],
): Promise<Check[]> {
  return (
    await Promise.all(
      pipeline.stages.map(async (stage, index) => {
        if (!verified[index]) return requirementChecks(index);
        const args = {
          ...repoArgs(pipeline),
          branch: stage.branch,
          request: { timeout: 4000 },
        };
        const [classic, rules] = await Promise.allSettled([
          gh.repos.getBranchProtection(args),
          gh.repos.getBranchRules({ ...args, per_page: 100, page: 1 }),
        ]);
        return requirementChecks(
          index,
          classic.status === 'fulfilled'
            ? classicEvidence(classic.value.data)
            : undefined,
          rules.status === 'fulfilled'
            ? ruleEvidence(rules.value.data, rules.value.headers?.link)
            : undefined,
        );
      }),
    )
  ).flat();
}
