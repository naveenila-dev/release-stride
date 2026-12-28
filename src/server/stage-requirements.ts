import type { IntegrationHealth, Pipeline } from '../shared/types.js';
import { installation, repoArgs } from './github.js';

type Evidence = { reviews: number | null; checks: boolean | null };
type Check = IntegrationHealth['checks'][number];
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const count = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null;
function namedChecks(value: unknown, key: string): boolean | null {
  if (!Array.isArray(value)) return null;
  if (value.some(entry => object(entry) && typeof entry[key] === 'string' && entry[key].trim())) return true;
  return value.length === 0 ? false : null;
}

// Interpret only the two requirements we report. Never return provider names,
// URLs, ruleset sources, bypass actors or errors in the support report.
function classicEvidence(data: unknown): Evidence {
  if (!object(data) || typeof data.url !== 'string') return { reviews: null, checks: null };
  const reviews = data.required_pull_request_reviews;
  const checks = data.required_status_checks;
  const contexts = object(checks) && Array.isArray(checks.contexts) ? checks.contexts : null;
  const named = object(checks) ? namedChecks(checks.checks, 'context') : null;
  let requiredChecks: boolean | null = null;
  if (checks == null) requiredChecks = false;
  else if (named === true || contexts?.some(value => typeof value === 'string' && value.trim())) requiredChecks = true;
  else if (object(checks)) {
    // An empty legacy list must not hide a malformed modern list (or vice
    // versa). Either valid representation can still supply positive evidence.
    const legacyAbsent = checks.contexts === undefined || contexts?.length === 0;
    const modernAbsent = checks.checks === undefined || named === false;
    if (legacyAbsent && modernAbsent && (contexts || named === false)) requiredChecks = false;
  }
  return { reviews: reviews == null ? 0 : object(reviews) ? count(reviews.required_approving_review_count) : null, checks: requiredChecks };
}

function ruleEvidence(data: unknown, link: unknown): Evidence {
  if (!Array.isArray(data)) return { reviews: null, checks: null };
  // One bounded page. Even a missing Link header must not make a full page
  // look exhaustive. Positive evidence remains useful on a partial page.
  const complete = data.length < 100 && !(typeof link === 'string' && /rel="?next"?/.test(link));
  let reviews: number | null = complete ? 0 : null, checks: boolean | null = complete ? false : null;
  for (const rule of data) {
    if (!object(rule) || typeof rule.type !== 'string') {
      if (!reviews) reviews = null;
      if (!checks) checks = null;
      continue;
    }
    if (rule.type === 'pull_request') {
      const value = object(rule.parameters) ? count(rule.parameters.required_approving_review_count) : null;
      if (value !== null && value > (reviews ?? 0)) reviews = value;
      else if (value === null && !reviews) reviews = null;
    }
    if (rule.type === 'required_status_checks') {
      const value = object(rule.parameters) ? namedChecks(rule.parameters.required_status_checks, 'context') : null;
      checks = checks === true || value === true ? true : value === null ? null : checks;
    }
  }
  return { reviews, checks };
}

export function requirementChecks(index: number, classic?: Evidence, rules?: Evidence): Check[] {
  const suffix = 'This snapshot does not verify bypass permissions or guarantee a merge. Inspect branch protection and active rulesets in GitHub; keep the App out of bypass lists, then refresh after changes.';
  const reviewCount = Math.max(classic?.reviews ?? 0, rules?.reviews ?? 0);
  const hasChecks = classic?.checks === true || rules?.checks === true;
  return (['reviews', 'checks'] as const).map(kind => {
    const positive = kind === 'reviews' ? reviewCount > 0 : hasChecks;
    const complete = classic?.[kind] != null && rules?.[kind] != null;
    const fromClassic = kind === 'reviews' ? (classic?.reviews ?? 0) >= reviewCount && reviewCount > 0 : classic?.checks === true;
    const source = fromClassic ? 'classic branch protection' : 'active branch rules';
    let detail: string;
    if (positive) {
      detail = kind === 'reviews'
        ? `At least ${reviewCount} approving review(s) required by ${source}. Other requirements may also apply.`
        : `Named required status checks observed in ${source}. Required workflows and other requirements may also apply.`;
    } else if (complete) {
      detail = kind === 'reviews'
        ? 'No positive approving-review count observed in classic protection or active branch rules. Ask a repository administrator to require approving reviews; code-owner and other review requirements need manual inspection.'
        : 'No named required status checks observed in classic protection or active branch rules. Ask a repository administrator to configure CI requirements; required workflows need manual inspection.';
    } else {
      detail = 'Requirement inspection is incomplete or unavailable. Verify repository and stage access, Administration read and Metadata read permissions, GitHub availability and rate limits, then retry. A missing protection response (including 404), malformed data or partial rules page cannot establish absence.';
    }
    return { id: `branch-${kind}-${index + 1}`, title: `Stage ${index + 1} ${kind === 'reviews' ? 'approving reviews' : 'required status checks'}`, status: positive ? 'passed' : complete ? 'warning' : 'unknown', detail: `${detail} ${suffix}` };
  });
}

export async function stageRequirements(gh: Awaited<ReturnType<typeof installation>>, pipeline: Pipeline, verified: boolean[]): Promise<Check[]> {
  return (await Promise.all(pipeline.stages.map(async (stage, index) => {
    if (!verified[index]) return requirementChecks(index);
    const args = { ...repoArgs(pipeline), branch: stage.branch, request: { timeout: 4000 } };
    const [classic, rules] = await Promise.allSettled([
      gh.repos.getBranchProtection(args), gh.repos.getBranchRules({ ...args, per_page: 100, page: 1 })
    ]);
    return requirementChecks(index,
      classic.status === 'fulfilled' ? classicEvidence(classic.value.data) : undefined,
      rules.status === 'fulfilled' ? ruleEvidence(rules.value.data, rules.value.headers?.link) : undefined);
  }))).flat();
}
