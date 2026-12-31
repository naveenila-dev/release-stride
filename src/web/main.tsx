import { HotfixPanel } from './hotfixes';
import { BranchRetryReview } from './branch-retry';
import { ReassignmentForm } from './reassignment';
import { PipelineForm } from './pipeline-setup';
import { SignInRecovery } from './sign-in-recovery';
import { DemoNotice, PreviewReset } from './demo-preview';
import { UserAccessList } from './user-access';
import {
  canPromoteGroup,
  promotionGroup,
  promotionSelection,
  requiredPromotionSelection,
  togglePromotionSelection,
} from './promotion';
import {
  DependenciesForm,
  DependencyPicker,
  DependencySummary,
} from './dependencies';
import { ReadinessPanel } from './readiness';
import { DeploymentPanel } from './deployments';
import { FirstRunChecklist } from './onboarding';
import { WorkerRecoveryPanel } from './worker-recovery';
import { IntegrationHealthPanel } from './integration-health';
import { demoScenarios, type DemoScenario } from '../shared/demo';
import { memberUpdate } from './members';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  Board,
  Pipeline,
  Promotion,
  User,
  RegisteredUser,
  Organization,
  MemberCandidate,
  RepositoryCollaborator,
  CollaboratorPage,
  UserDirectoryEntry,
  UserAccessAction,
} from '../shared/types';
import './style.css';
async function request<T>(path: string, data?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    ...(data !== undefined
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        }
      : {}),
  });
  const json = await response.json();
  if (response.status === 401)
    window.dispatchEvent(new Event('session-expired'));
  if (!response.ok) throw new Error(json.error || 'Request failed');
  return json;
}
type Dialog =
  | { type: 'retry-branch'; id: string }
  | { type: 'reassign'; id: string }
  | { type: 'dependencies'; id: string }
  | { type: 'deployments' }
  | { type: 'integration-health' }
  | { type: 'worker-recovery' }
  | { type: 'onboarding' }
  | { type: 'readiness'; endpoint: string }
  | { type: 'pipeline' }
  | { type: 'profile' }
  | { type: 'setup' }
  | { type: 'discard'; id: string; key: string }
  | { type: 'item' }
  | { type: 'conflict'; job: Promotion }
  | null;
function CopyBranch({ branch }: { branch: string }) {
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(''), 3000);
    return () => clearTimeout(timer);
  }, [feedback]);
  return (
    <span className="branch-copy">
      <button
        type="button"
        className="text-button"
        aria-label={`Copy branch name ${branch}`}
        title="Copy branch name"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(branch);
            setFeedback('Copied');
          } catch {
            setFeedback(
              'Copy failed. Select the branch name to copy manually.',
            );
          }
        }}
      >
        <svg
          aria-hidden="true"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="9" y="9" width="12" height="12" rx="2" />
          <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
        </svg>
      </button>
      <span role="status">{feedback}</span>
    </span>
  );
}
function Brand({
  name = 'ReleaseStride',
  logoUrl,
}: {
  name?: string;
  logoUrl?: string;
}) {
  if (name === 'ReleaseStride' && !logoUrl) {
    return (
      <img
        className="brand-logo"
        src="/branding/release-stride-logo.svg"
        alt="ReleaseStride"
      />
    );
  }
  return (
    <>
      {logoUrl ? (
        <span className="workspace-avatar">
          <img src={logoUrl} alt="" />
        </span>
      ) : (
        <img className="brand-mark" src="/branding/release-stride.svg" alt="" />
      )}
      <strong>{name}</strong>
    </>
  );
}
function DemoControls({
  admin,
  busy,
  preview,
}: {
  admin: boolean;
  busy: boolean;
  preview?: boolean;
}) {
  const [scenario, setScenario] = useState<DemoScenario>('overview');
  const [active, setActive] = useState<DemoScenario | null>(null);
  const [resetting, setResetting] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    request<{ scenario: DemoScenario }>('/demo-scenario')
      .then((value) => {
        setScenario(value.scenario);
        setActive(value.scenario);
      })
      .catch((error) => setError(error.message));
  }, []);
  const guidance = demoScenarios.find((value) => value.id === active)?.guidance;
  return (
    <section className="demo-controls" aria-label="Local demo scenarios">
      <div className="demo-scenario-actions">
        <label htmlFor="demo-scenario">Demo scenario</label>
        <select
          id="demo-scenario"
          value={scenario}
          disabled={!admin || busy || resetting || !active}
          onChange={(event) => setScenario(event.target.value as DemoScenario)}
        >
          {demoScenarios.map((value) => (
            <option key={value.id} value={value.id}>
              {value.name}
            </option>
          ))}
        </select>
        {admin ? (
          <button
            className="button"
            disabled={busy || resetting || !active}
            onClick={async () => {
              setResetting(true);
              setError('');
              try {
                await request('/demo-scenario', { scenario });
                window.location.assign('/');
              } catch (error: any) {
                setError(error.message);
                setResetting(false);
              }
            }}
          >
            {resetting ? 'Resetting…' : 'Load / reset scenario'}
          </button>
        ) : (
          <span>View as admin to reset scenarios.</span>
        )}
      </div>
      <p role="status">{guidance}</p>
      <p>
        {preview
          ? 'Loading replaces simulation data for tabs sharing your browser session; other visitors are unaffected.'
          : 'Loading replaces all local demo data for every tab.'}{' '}
        Git stages show branch progress; deployment outcomes are simulated
        examples.
      </p>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
function App() {
  const [identity, setIdentity] = useState<{
      user: User;
      demo: boolean;
      preview?: boolean;
    } | null>(null),
    [loaded, setLoaded] = useState(false);
  const [demoRuntime, setDemoRuntime] = useState(false);
  const [pipelines, setPipelines] = useState<Pipeline[]>([]),
    [selectedPipeline, setSelectedPipeline] = useState('');
  const currentPipeline = useRef(selectedPipeline);
  currentPipeline.current = selectedPipeline;
  const [board, setBoard] = useState<Board | null>(null),
    [selected, setSelected] = useState<string[]>([]);
  const [dialog, setDialog] = useState<Dialog>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [query, setQuery] = useState(''),
    [tab, setTab] = useState<
      'board' | 'promotions' | 'activity' | 'members' | 'details' | 'hotfixes'
    >('board');
  const [organization, setOrganization] = useState<Organization>({
    name: 'ReleaseStride',
    logoUrl: '',
    version: 0,
  });
  const organizationName = organization.name.trim() || 'ReleaseStride';
  const admin = identity?.user.role === 'admin';
  useEffect(() => {
    const expire = () => {
      setIdentity(null);
      setBoard(null);
      setPipelines([]);
      setSelectedPipeline('');
      setSelected([]);
      setDialog(null);
    };
    window.addEventListener('session-expired', expire);
    return () => window.removeEventListener('session-expired', expire);
  }, []);
  const refresh = useCallback(async () => {
    const nextIdentity = await request<{
      user: User;
      demo: boolean;
      preview?: boolean;
    }>('/me');
    if (nextIdentity.user.role !== 'admin')
      setDialog((current) => (current?.type === 'setup' ? null : current));
    setIdentity((current) =>
      current && JSON.stringify(current) === JSON.stringify(nextIdentity)
        ? current
        : nextIdentity,
    );
    setOrganization(await request<Organization>('/organization'));
    const all = await request<Pipeline[]>('/pipelines');
    setPipelines(all);
    if (selectedPipeline) {
      const next = await request<Board>(`/pipelines/${selectedPipeline}`);
      if (currentPipeline.current === selectedPipeline) setBoard(next);
    } else if (all.length) setSelectedPipeline(all[0].id);
  }, [selectedPipeline]);
  useEffect(() => {
    request<{ user: User; demo: boolean; preview?: boolean }>('/me')
      .then((value) => {
        setIdentity(value);
        setDemoRuntime(value.demo);
      })
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);
  useEffect(() => {
    setSelected([]);
  }, [selectedPipeline]);
  useEffect(() => {
    if (!identity) return;
    let live = true;
    refresh().catch((e) => {
      if (live) setError(e.message);
    });
    const timer = setInterval(() => refresh().catch(() => {}), 7000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [identity, refresh]);
  async function act(action: () => Promise<unknown>, close = false) {
    setBusy(true);
    setError('');
    try {
      await action();
      if (close) setDialog(null);
      setSelected([]);
      await refresh();
      return true;
    } catch (e: any) {
      setError(e.message);
      await refresh().catch(() => {});
      return false;
    } finally {
      setBusy(false);
    }
  }
  const prefix = `/pipelines/${selectedPipeline}`;
  async function post(path: string, data: unknown = {}) {
    return request(prefix + path, data);
  }
  if (!loaded) return <div className="loading">Loading ReleaseStride…</div>;
  if (!identity)
    return (
      <div className="login">
        <div className="login-card">
          <div className="organization-brand">
            <Brand />
          </div>
          <h1>
            A clear path
            <br />
            from idea to release.
          </h1>
          <p>
            Bring your repositories, work items, and release stages together.
          </p>
          <a className="button primary" href="/api/auth/signin">
            Sign in with Google or GitHub →
          </a>
          {demoRuntime && (
            <button
              className="button"
              onClick={async () => {
                await request('/demo-role', { role: 'admin' });
                setIdentity(await request('/me'));
              }}
            >
              Return to demo administrator
            </button>
          )}
          <small>Access is limited to approved team members.</small>
        </div>
        <div className="login-art">
          <span>DEVELOP</span>
          <i />
          <span>REVIEW</span>
          <i />
          <span>RELEASE</span>
        </div>
      </div>
    );
  const pipeline =
    board?.pipeline.id === selectedPipeline ? board.pipeline : undefined;
  const selectedIds = board
    ? promotionSelection(board, identity.user, selected)
    : [];
  const manager =
    admin || !!pipeline?.releaseManagers?.includes(identity.user.email);
  const openRequests =
    board?.requests.filter(
      (r) =>
        r.status === 'open' &&
        (admin || r.assigneeEmail === identity.user.email),
    ) ?? [];
  return (
    <div className="shell">
      <main>
        <header className="topbar">
          <a
            className="organization-brand"
            href="/"
            aria-label={`${organizationName} home`}
          >
            <Brand
              name={organizationName}
              logoUrl={organization.logoUrl.trim()}
            />
          </a>
          <div className="topbar-right">
            <span className="role">
              {admin
                ? 'Administrator'
                : manager
                  ? 'Release manager'
                  : 'Developer'}
            </span>
            <Dropdown
              label="User profile options"
              trigger={
                <span className="avatar">
                  {identity.user.name.slice(0, 1).toUpperCase()}
                </span>
              }
            >
              <div className="profile-menu-info">
                <strong>{identity.user.name}</strong>
                <small>{identity.user.email}</small>
              </div>
              <button onClick={() => setDialog({ type: 'profile' })}>
                View Profile
              </button>
              {admin && (
                <>
                  <button onClick={() => setDialog({ type: 'onboarding' })}>
                    First-run checklist
                  </button>
                  <button onClick={() => setDialog({ type: 'setup' })}>
                    Setup
                  </button>
                </>
              )}
              <a href="/api/auth/signout">Sign Out</a>
            </Dropdown>
          </div>
        </header>
        {identity.demo && (
          <>
            <div className="demo-banner">
              <DemoNotice preview={identity.preview} />
              {identity.preview && <PreviewReset />}
              <button
                onClick={() =>
                  act(async () => {
                    await request('/demo-role', {
                      role: admin ? 'developer' : 'admin',
                    });
                    setIdentity(await request('/me'));
                  })
                }
                disabled={busy}
              >
                View as {admin ? 'developer' : 'admin'} ↗
              </button>
            </div>
            <DemoControls
              admin={admin}
              busy={busy}
              preview={identity.preview}
            />
          </>
        )}
        <div className="content">
          <div className="page-heading">
            <div className="pipeline-picker">
              <label htmlFor="pipeline-select">Pipeline</label>
              <h1>
                <select
                  id="pipeline-select"
                  value={selectedPipeline}
                  disabled={!pipelines.length}
                  onChange={(e) => {
                    setBoard(null);
                    setSelected([]);
                    setSelectedPipeline(e.target.value);
                  }}
                >
                  {!pipelines.length && (
                    <option value="">Your pipelines</option>
                  )}
                  {pipelines.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.active ? '' : ' (inactive)'}
                    </option>
                  ))}
                </select>
              </h1>
            </div>
            <div className="heading-actions">
              {admin && (
                <button
                  className="button"
                  onClick={() => setDialog({ type: 'onboarding' })}
                >
                  First-run checklist
                </button>
              )}
              {admin && (
                <button
                  className="button"
                  onClick={() => setDialog({ type: 'pipeline' })}
                >
                  + New pipeline
                </button>
              )}
              <button
                className="button primary"
                disabled={!pipeline?.active || busy}
                onClick={() => setDialog({ type: 'item' })}
              >
                + New work item
              </button>
            </div>
          </div>
          {error && (
            <div className="error" role="alert">
              {error}
              <button aria-label="Dismiss error" onClick={() => setError('')}>
                ×
              </button>
            </div>
          )}
          {!pipeline || !board ? (
            <div className="empty">
              <h2>
                {pipelines.length
                  ? 'Loading pipeline…'
                  : 'Your next release starts here.'}
              </h2>
              <p>
                {admin
                  ? 'Create a pipeline and connect a GitHub repository to get started.'
                  : 'Ask your administrator to add you to a pipeline.'}
              </p>
              {admin && (
                <button
                  className="button primary"
                  onClick={() => setDialog({ type: 'pipeline' })}
                >
                  Create pipeline
                </button>
              )}
            </div>
          ) : (
            <>
              {!pipeline.active && (
                <div className="notice">
                  This pipeline is inactive. Its history remains available.
                  Reactivate it to create work items or promote changes.
                </div>
              )}
              {board.github?.alerts
                .filter((a) => !a.acknowledgedAt)
                .map((alert) => (
                  <div className="notice" role="alert" key={alert.key}>
                    <p>{alert.message}</p>
                    {manager && alert.kind === 'branch_moved' && (
                      <button
                        className="button"
                        disabled={busy}
                        onClick={() =>
                          act(() =>
                            post('/github-alerts/acknowledge', {
                              key: alert.key,
                            }),
                          )
                        }
                      >
                        Acknowledge reviewed movement
                      </button>
                    )}
                  </div>
                ))}
              <div className="board-toolbar">
                <nav className="tabs" aria-label="Pipeline views">
                  {(
                    [
                      { id: 'board', label: 'Pipeline board' },
                      { id: 'promotions', label: 'Promotions' },
                      { id: 'hotfixes', label: 'Hotfixes' },
                      { id: 'activity', label: 'Activity history' },
                      {
                        id: 'members',
                        label: manager ? 'Manage members' : 'Members',
                      },
                      { id: 'details', label: 'Pipeline details' },
                    ] as const
                  ).map((view) => (
                    <button
                      key={view.id}
                      aria-current={tab === view.id ? 'page' : undefined}
                      className={tab === view.id ? 'active' : ''}
                      onClick={() => setTab(view.id)}
                    >
                      {view.label}
                      {view.id === 'promotions' &&
                        board.promotions.some(
                          (p) =>
                            ['conflict', 'failed'].includes(p.status) &&
                            p.error !== 'Canceled by administrator.',
                        ) && (
                          <span
                            className="attention-dot"
                            aria-label="Needs attention"
                          />
                        )}
                    </button>
                  ))}
                </nav>
                <button
                  className="refresh"
                  aria-label="Refresh pipeline"
                  title="Refresh pipeline"
                  disabled={busy}
                  onClick={() => act(refresh)}
                >
                  ↻
                </button>
              </div>
              {tab === 'board' && (
                <div className="board-controls">
                  <details className="summary-toggle">
                    <summary>Work item summary</summary>
                    <div className="metrics">
                      <Metric
                        label="TOTAL WORK ITEMS"
                        value={board.items.length}
                        detail="Across all stages"
                      />
                      <Metric
                        label="READY TO PROMOTE"
                        value={
                          board.items.filter(
                            (i) =>
                              i.status === 'ready' &&
                              i.stageIndex < pipeline.stages.length - 1,
                          ).length
                        }
                        detail="Reviewed and merged"
                      />
                      <Metric
                        label="NEEDS ATTENTION"
                        value={
                          board.promotions.filter(
                            (p) =>
                              ['conflict', 'failed'].includes(p.status) &&
                              p.error !== 'Canceled by administrator.',
                          ).length
                        }
                        detail="Conflicts or failed promotions"
                        accent
                      />
                      <Metric
                        label="FINAL GIT STAGE"
                        value={
                          board.items.filter(
                            (i) =>
                              !i.hotfix &&
                              i.stageIndex === pipeline.stages.length - 1,
                          ).length
                        }
                        detail="In the final Git stage"
                      />
                    </div>
                  </details>
                  <label className="search">
                    <span aria-hidden="true">⌕</span>
                    <input
                      aria-label="Search work items"
                      placeholder="Search work items…"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </label>
                </div>
              )}
              {tab === 'board' ? (
                <>
                  <div
                    className="board"
                    role="region"
                    aria-label="Pipeline board stages"
                    tabIndex={0}
                  >
                    {[
                      { name: 'In Progress', branch: '' },
                      ...pipeline.stages,
                    ].map((stage, column) => {
                      const dev = column === 0,
                        index = column - 1;
                      const stageItems = board.items.filter(
                        (i) =>
                          !i.hotfix &&
                          i.status !== 'discarded' &&
                          (dev
                            ? i.stageIndex === 0 &&
                              ['creating', 'in_progress', 'failed'].includes(
                                i.status,
                              )
                            : i.stageIndex === index &&
                              !['creating', 'in_progress', 'failed'].includes(
                                i.status,
                              )),
                      );
                      const items = stageItems.filter((i) =>
                        `${i.key} ${i.title}`
                          .toLowerCase()
                          .includes(query.toLowerCase()),
                      );
                      const chosen = selectedIds.filter((id) =>
                        stageItems.some((i) => i.id === id),
                      );
                      const hiddenChosen = chosen.filter(
                        (id) => !items.some((i) => i.id === id),
                      ).length;
                      return (
                        <section
                          className="stage"
                          key={stage.branch || 'development'}
                        >
                          <div className="stage-header">
                            <span
                              className={`stage-number ${index === pipeline.stages.length - 1 ? 'final' : ''}`}
                            >
                              {dev ? 'D' : column}
                            </span>
                            <h2>{stage.name}</h2>
                            <span className="count">{items.length}</span>
                            {dev && (
                              <button
                                className="stage-add"
                                aria-label="Add work item in In Progress"
                                title="Add work item"
                                disabled={!pipeline.active || busy}
                                onClick={() => setDialog({ type: 'item' })}
                              >
                                +
                              </button>
                            )}
                          </div>
                          <div className="stage-branch">
                            {dev
                              ? `Branches from ${pipeline.stages[0].branch}`
                              : `⑂ ${stage.branch}`}
                          </div>
                          <div className="stage-items">
                            {items.map((item) => {
                              const owner =
                                admin ||
                                item.ownerEmail === identity.user.email;
                              const ownerName =
                                item.ownerEmail === identity.user.email
                                  ? identity.user.name
                                  : pipeline.memberGithubLogins?.[
                                      item.ownerEmail
                                    ] || item.ownerEmail.split('@')[0];
                              const ownerInitials =
                                ownerName
                                  .trim()
                                  .split(/[\s._-]+/)
                                  .filter(Boolean)
                                  .slice(0, 2)
                                  .map((part) => part[0])
                                  .join('')
                                  .toUpperCase() || '?';
                              const group = promotionGroup(board, item);
                              const plan = requiredPromotionSelection(
                                board,
                                identity.user,
                                item,
                              );
                              const canPromote = canPromoteGroup(
                                board,
                                identity.user,
                                item,
                                busy,
                              );
                              const readinessPr = board.promotions.find(
                                (p) =>
                                  p.itemIds.includes(item.id) &&
                                  p.targetIndex === item.stageIndex + 1 &&
                                  p.status !== 'completed' &&
                                  p.error !== 'Canceled by administrator.',
                              );
                              const latestPr = board.promotions.find(
                                (p) =>
                                  p.itemIds.includes(item.id) &&
                                  p.prUrl &&
                                  p.status !== 'failed',
                              );
                              const prUrl =
                                latestPr?.prUrl ||
                                (item.sourcePr
                                  ? `https://github.com/${pipeline.repository}/pull/${item.sourcePr}/files`
                                  : `https://github.com/${pipeline.repository}/pulls?q=${encodeURIComponent(`is:pr head:${item.branch} base:${pipeline.stages[0].branch}`)}`);
                              return (
                                <article
                                  className={`work-card ${selectedIds.includes(item.id) ? 'checked' : ''}`}
                                  key={item.id}
                                >
                                  <div className="card-top">
                                    <input
                                      type="checkbox"
                                      aria-label={`Select ${item.key}${plan.items.length > group.length ? ` with required items (${plan.items.length} items)` : group.length > 1 ? ` and its promotion group (${group.length} items)` : ''}`}
                                      disabled={!canPromote}
                                      checked={selectedIds.includes(item.id)}
                                      onChange={(e) => {
                                        const checked = e.target.checked;
                                        setSelected((s) =>
                                          togglePromotionSelection(
                                            board,
                                            identity.user,
                                            s,
                                            item,
                                            checked,
                                          ),
                                        );
                                      }}
                                    />
                                    <span
                                      title={item.type}
                                      className={`type-icon ${item.type}`}
                                    >
                                      {item.type === 'bug'
                                        ? '○'
                                        : item.type === 'task'
                                          ? '✓'
                                          : '◇'}
                                    </span>
                                    <span className="item-key" title={item.key}>
                                      {item.key}
                                    </span>
                                    <Dropdown
                                      label={`More actions for ${item.key}`}
                                      trigger={
                                        <svg
                                          aria-hidden="true"
                                          width="16"
                                          height="16"
                                          viewBox="0 0 24 24"
                                          fill="currentColor"
                                        >
                                          <circle cx="5" cy="12" r="2" />
                                          <circle cx="12" cy="12" r="2" />
                                          <circle cx="19" cy="12" r="2" />
                                        </svg>
                                      }
                                    >
                                      <button
                                        disabled={!canPromote}
                                        onClick={() =>
                                          act(() =>
                                            post('/advance', {
                                              itemIds: plan.items.map(
                                                (peer) => peer.id,
                                              ),
                                              sourceIndex: index,
                                            }),
                                          )
                                        }
                                      >
                                        {plan.items.length > group.length
                                          ? `Promote with prerequisites (${plan.items.length})`
                                          : group.length > 1
                                            ? `Promote group (${group.length}) to next stage`
                                            : 'Promote to next stage'}
                                      </button>
                                      <a
                                        href={prUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                      >
                                        View Pull Request ↗
                                      </a>
                                      {((dev &&
                                        item.status === 'in_progress') ||
                                        readinessPr) && (
                                        <button
                                          onClick={() =>
                                            setDialog({
                                              type: 'readiness',
                                              endpoint: `${prefix}/${dev ? `items/${item.id}` : `promotions/${readinessPr!.id}`}/readiness`,
                                            })
                                          }
                                        >
                                          Check promotion readiness
                                        </button>
                                      )}
                                      <button
                                        disabled={
                                          !dev ||
                                          item.status !== 'in_progress' ||
                                          !pipeline.active ||
                                          busy ||
                                          !(owner || manager)
                                        }
                                        onClick={() =>
                                          setDialog({
                                            type: 'dependencies',
                                            id: item.id,
                                          })
                                        }
                                      >
                                        Edit dependencies
                                      </button>
                                      {manager && (
                                        <button
                                          disabled={
                                            !pipeline.active ||
                                            busy ||
                                            item.status === 'creating' ||
                                            item.stageIndex ===
                                              pipeline.stages.length - 1
                                          }
                                          onClick={() =>
                                            setDialog({
                                              type: 'reassign',
                                              id: item.id,
                                            })
                                          }
                                        >
                                          Reassign owner
                                        </button>
                                      )}
                                      {dev &&
                                        item.status === 'failed' &&
                                        (owner || manager) && (
                                          <button
                                            disabled={!pipeline.active || busy}
                                            onClick={() =>
                                              setDialog({
                                                type: 'retry-branch',
                                                id: item.id,
                                              })
                                            }
                                          >
                                            Retry branch creation
                                          </button>
                                        )}
                                      <button
                                        className="danger"
                                        disabled={
                                          !dev ||
                                          !pipeline.active ||
                                          busy ||
                                          !['in_progress', 'failed'].includes(
                                            item.status,
                                          ) ||
                                          !(owner || manager)
                                        }
                                        onClick={() =>
                                          setDialog({
                                            type: 'discard',
                                            id: item.id,
                                            key: item.key,
                                          })
                                        }
                                      >
                                        Close / Discard at dev stage
                                      </button>
                                    </Dropdown>
                                    <span
                                      className="card-owner avatar"
                                      role="img"
                                      aria-label={`Owner: ${ownerName}, ${item.ownerEmail}`}
                                      title={`${ownerName} · ${item.ownerEmail}`}
                                    >
                                      {ownerInitials}
                                    </span>
                                  </div>
                                  <h3>{item.title}</h3>
                                  {group.length > 1 && (
                                    <p className="promotion-group">
                                      <strong>
                                        Promotion group · {group.length} items
                                      </strong>
                                      <span>
                                        {group
                                          .map((peer) => peer.key)
                                          .join(', ')}
                                      </span>
                                      <span>
                                        Selected and promoted together
                                        {group.every(
                                          (peer) =>
                                            peer.commitSha &&
                                            peer.commitSha === item.commitSha,
                                        )
                                          ? ' · Shared squash commit'
                                          : ' · Active promotion PR'}
                                      </span>
                                    </p>
                                  )}
                                  <DependencySummary
                                    board={board}
                                    item={item}
                                  />
                                  {!!item.dependencyIds?.length &&
                                    (manager || (dev && owner)) &&
                                    plan.error && (
                                      <p className="card-error">{plan.error}</p>
                                    )}
                                  {item.error && (
                                    <p className="card-error">{item.error}</p>
                                  )}
                                  <div className="card-meta">
                                    <div className="card-branch">
                                      <span aria-hidden="true">⑂</span>
                                      <span
                                        className="card-branch-name"
                                        title={item.branch}
                                      >
                                        {item.branchUrl ? (
                                          <a
                                            href={item.branchUrl}
                                            target="_blank"
                                            rel="noreferrer"
                                          >
                                            {item.branch}
                                          </a>
                                        ) : (
                                          item.branch
                                        )}
                                      </span>
                                      <CopyBranch branch={item.branch} />
                                    </div>
                                    <span
                                      className={`item-status ${item.status}`}
                                    >
                                      {item.status.replaceAll('_', ' ')}
                                    </span>
                                  </div>
                                  {dev &&
                                    item.status === 'in_progress' &&
                                    owner && (
                                      <button
                                        className="text-button card-promote"
                                        disabled={!canPromote}
                                        onClick={() =>
                                          act(() =>
                                            post('/advance', {
                                              itemIds: plan.items.map(
                                                (peer) => peer.id,
                                              ),
                                              sourceIndex: -1,
                                            }),
                                          )
                                        }
                                      >
                                        Promote →
                                      </button>
                                    )}
                                </article>
                              );
                            })}
                            {!items.length && (
                              <div className="stage-empty">
                                No work items here yet
                              </div>
                            )}
                          </div>
                          {!!chosen.length && (
                            <p className="promotion-selection" role="status">
                              Selected:{' '}
                              {chosen
                                .map(
                                  (id) =>
                                    board.items.find((i) => i.id === id)?.key,
                                )
                                .join(', ')}
                              {hiddenChosen > 0 &&
                                ` · ${hiddenChosen} hidden by search`}
                            </p>
                          )}
                          {!!chosen.length &&
                            index < pipeline.stages.length - 1 &&
                            (dev || manager) && (
                              <button
                                className="promote-button"
                                disabled={
                                  !chosen.length || busy || !pipeline.active
                                }
                                onClick={() =>
                                  act(() =>
                                    post('/advance', {
                                      itemIds: chosen,
                                      sourceIndex: index,
                                    }),
                                  )
                                }
                              >
                                Promote selected{' '}
                                {chosen.length > 0 && `(${chosen.length})`}{' '}
                                <span>→</span>
                              </button>
                            )}
                          {dev && (
                            <div className="final-label">
                              Promote to merge into {pipeline.stages[0].name}
                            </div>
                          )}
                          {index === pipeline.stages.length - 1 && (
                            <div className="final-label">✓ Final Git stage</div>
                          )}
                        </section>
                      );
                    })}
                  </div>
                  <div className="board-caption">
                    <span>
                      ⓘ Select work items, then Promote selected to merge and
                      move them one stage forward. The following stage PR opens
                      automatically.
                    </span>
                    <span>GitHub reviews & checks stay in control</span>
                  </div>
                  {!!openRequests.length && (
                    <section className="panel">
                      <h2>
                        Resolution requests{' '}
                        <span className="count">{openRequests.length}</span>
                      </h2>
                      {openRequests.map((r) => {
                        const job = board.promotions.find(
                          (p) => p.id === r.promotionId,
                        );
                        return (
                          <div className="resolution" key={r.id}>
                            <div>
                              <strong>
                                {pipeline.stages[r.stageIndex].name} ·{' '}
                                {r.assigneeEmail}
                              </strong>
                              <p>{r.message}</p>
                              <p className="muted">
                                {identity.demo ? (
                                  <>
                                    Simulated conflict: choose Submit resolution
                                    to prepare a simulated review PR. No Git
                                    commands or push are needed.
                                  </>
                                ) : (
                                  <>
                                    Push the completed resolution to{' '}
                                    <code>{r.branch}</code>, then submit it for
                                    PR review.
                                  </>
                                )}
                              </p>
                              {!identity.demo && (
                                <pre>{`git fetch origin\ngit switch --track origin/${r.branch}\ngit cherry-pick ${(job?.remainingShas ?? []).join(' ')}\n# Resolve conflicts; git add <files>; git cherry-pick --continue\ngit push origin HEAD:${r.branch}`}</pre>
                              )}
                            </div>
                            <button
                              className="button"
                              disabled={
                                busy ||
                                !pipeline.active ||
                                job?.status !== 'conflict'
                              }
                              onClick={() =>
                                act(() =>
                                  post(
                                    `/promotions/${r.promotionId}/submit-resolution`,
                                  ),
                                )
                              }
                            >
                              Submit resolution →
                            </button>
                          </div>
                        );
                      })}
                    </section>
                  )}
                </>
              ) : tab === 'hotfixes' ? (
                <HotfixPanel
                  key={pipeline.id}
                  board={board}
                  user={identity.user}
                  busy={busy}
                  simulated={identity.demo}
                  onAction={(path, data) => act(() => post(path, data))}
                  onReadiness={(path) =>
                    setDialog({
                      type: 'readiness',
                      endpoint: `${prefix}${path}`,
                    })
                  }
                  onReassign={(id) => setDialog({ type: 'reassign', id })}
                />
              ) : tab === 'promotions' ? (
                <>
                  <section className="panel">
                    <div className="panel-heading">
                      <h2>Promotions</h2>
                      {manager && (
                        <button
                          className="button"
                          disabled={busy}
                          onClick={() => setDialog({ type: 'worker-recovery' })}
                        >
                          Worker recovery
                        </button>
                      )}
                      <span className="muted">
                        Reviewed changes, traceable progress
                      </span>
                    </div>
                    {!board.promotions.length ? (
                      <p className="muted">
                        Your promotion history will appear here.
                      </p>
                    ) : (
                      board.promotions.map((job) => (
                        <div className="promotion-row" key={job.id}>
                          <div className="promotion-detail">
                            <strong>
                              {job.itemIds
                                .map(
                                  (id) =>
                                    board.items.find((i) => i.id === id)?.key ||
                                    id,
                                )
                                .join(', ')}{' '}
                              <span className="muted">→</span>{' '}
                              {pipeline.stages[job.targetIndex].name}
                              {job.kind === 'hotfix_backport'
                                ? ' · Hotfix backport'
                                : ''}
                            </strong>
                            <small>
                              {new Date(job.createdAt).toLocaleString()} ·{' '}
                              {job.requestedBy}
                            </small>
                            {job.error && (
                              <p className="card-error">{job.error}</p>
                            )}
                            {job.conflictFiles?.length &&
                            job.status === 'conflict' ? (
                              <p className="card-error">
                                Conflicting files:{' '}
                                {job.conflictFiles.join(', ')}
                              </p>
                            ) : null}
                          </div>
                          <span className={`item-status ${job.status}`}>
                            {job.status.replaceAll('_', ' ')}
                          </span>
                          <div className="promotion-actions">
                            <button
                              className="text-button"
                              onClick={() =>
                                setDialog({
                                  type: 'readiness',
                                  endpoint: `${prefix}/promotions/${job.id}/readiness`,
                                })
                              }
                            >
                              Check readiness
                            </button>
                            {job.prUrl && (
                              <a
                                className="text-button"
                                href={job.prUrl}
                                target="_blank"
                                rel="noreferrer"
                              >
                                Review PR ↗
                              </a>
                            )}
                            {manager && job.status === 'awaiting_merge' && (
                              <button
                                className="button"
                                disabled={busy || !pipeline.active}
                                onClick={() =>
                                  act(() =>
                                    job.kind === 'hotfix_backport'
                                      ? post(`/promotions/${job.id}/complete`)
                                      : post('/advance', {
                                          itemIds: job.itemIds,
                                          sourceIndex: job.targetIndex - 1,
                                        }),
                                  )
                                }
                              >
                                {job.kind === 'hotfix_backport'
                                  ? 'Merge backport'
                                  : 'Merge & promote'}
                              </button>
                            )}
                            {manager &&
                              job.status === 'conflict' &&
                              !job.resolutionRequested && (
                                <button
                                  className="button"
                                  disabled={busy || !pipeline.active}
                                  onClick={() =>
                                    setDialog({ type: 'conflict', job })
                                  }
                                >
                                  Request resolution
                                </button>
                              )}
                            {manager &&
                              ['queued', 'running'].includes(job.status) && (
                                <button
                                  className="text-button"
                                  disabled={busy}
                                  onClick={() =>
                                    act(() =>
                                      post(`/promotions/${job.id}/reconcile`),
                                    )
                                  }
                                >
                                  Reconcile worker
                                </button>
                              )}
                            {manager &&
                              ['conflict', 'awaiting_merge', 'failed'].includes(
                                job.status,
                              ) &&
                              job.error !== 'Canceled by administrator.' && (
                                <button
                                  className="text-button danger"
                                  disabled={busy || !pipeline.active}
                                  onClick={() =>
                                    act(() =>
                                      post(`/promotions/${job.id}/cancel`),
                                    )
                                  }
                                >
                                  Cancel
                                </button>
                              )}
                          </div>
                        </div>
                      ))
                    )}
                  </section>
                </>
              ) : tab === 'members' ? (
                <section className="panel members-panel">
                  <h2>{manager ? 'Manage members' : 'Members'}</h2>
                  <ManagePipeline
                    key={pipeline.id}
                    pipeline={pipeline}
                    manager={manager}
                    busy={busy}
                    onSubmit={(data) => act(() => post('/members', data))}
                  />
                </section>
              ) : tab === 'details' ? (
                <section className="pipeline-details">
                  <section className="panel">
                    <h2>Pipeline details</h2>
                    <div className="pipeline-info">
                      <span
                        className={`status ${pipeline.active ? 'green' : 'gray'}`}
                      >
                        <i />
                        {pipeline.active
                          ? 'Active pipeline'
                          : 'Inactive pipeline'}
                      </span>
                      <a
                        href={`https://github.com/${pipeline.repository}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        ⑂ {pipeline.repository} ↗
                      </a>
                      <span>{pipeline.stages.length + 1} columns</span>
                      <span>
                        {pipeline.members.length}{' '}
                        {pipeline.members.length === 1 ? 'member' : 'members'}
                      </span>
                      {manager && (
                        <button
                          className="text-button deactivate"
                          disabled={busy}
                          onClick={() =>
                            act(() =>
                              post('/active', { active: !pipeline.active }),
                            )
                          }
                        >
                          {pipeline.active ? 'Deactivate' : 'Reactivate'}
                        </button>
                      )}
                    </div>
                  </section>
                  <section className="panel">
                    <div className="panel-heading">
                      <h2>Deployment tracking</h2>
                      <button
                        className="button"
                        onClick={() => setDialog({ type: 'deployments' })}
                      >
                        Check deployments
                      </button>
                    </div>
                    <p>
                      Inspect environment outcomes and workflow runs for the
                      exact stage branch commit.
                    </p>
                  </section>
                  {manager && (
                    <section className="panel">
                      <div className="panel-heading">
                        <h2>Integration health</h2>
                        <button
                          className="button"
                          disabled={busy}
                          onClick={() =>
                            setDialog({ type: 'integration-health' })
                          }
                        >
                          Check GitHub integration
                        </button>
                      </div>
                      <p>
                        Inspect App permissions, stage branches, merge settings
                        and signed webhook processing. Download a redacted
                        report for support.
                      </p>
                    </section>
                  )}
                  {manager && (
                    <section className="panel">
                      <div className="panel-heading">
                        <h2>Worker recovery</h2>
                        <button
                          className="button"
                          disabled={busy}
                          onClick={() => setDialog({ type: 'worker-recovery' })}
                        >
                          Inspect lock and worker
                        </button>
                      </div>
                      <p>
                        Inspect the lock owner, last progress, CodeBuild status
                        and logs before recovering a failed promotion.
                      </p>
                    </section>
                  )}
                  <section className="panel">
                    <div className="panel-heading">
                      <h2>GitHub reconciliation</h2>
                      {manager && (
                        <button
                          className="button"
                          disabled={busy}
                          onClick={() => act(() => post('/reconcile-github'))}
                        >
                          Reconcile GitHub
                        </button>
                      )}
                    </div>
                    <p className="muted">
                      {board.github
                        ? `Last checked ${new Date(board.github.checkedAt).toLocaleString()}`
                        : 'Waiting for a GitHub webhook or reconciliation.'}
                    </p>
                  </section>
                </section>
              ) : (
                <section className="panel">
                  <h2>Activity history</h2>
                  {board.activity.length ? (
                    board.activity.map((a) => (
                      <div className="activity-row" key={a.id}>
                        <span className="dot" />
                        <div>
                          <strong>{a.message}</strong>
                          <small>
                            {a.actor} · {new Date(a.createdAt).toLocaleString()}
                          </small>
                        </div>
                      </div>
                    ))
                  ) : (
                    <p className="muted">Pipeline activity will appear here.</p>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </main>
      {dialog && (
        <Modal
          title={
            dialog.type === 'retry-branch'
              ? 'Retry branch creation'
              : dialog.type === 'reassign'
                ? 'Reassign work item'
                : dialog.type === 'dependencies'
                  ? 'Edit dependencies'
                  : dialog.type === 'deployments'
                    ? 'Deployment tracking'
                    : dialog.type === 'integration-health'
                      ? 'Integration health'
                      : dialog.type === 'worker-recovery'
                        ? 'Worker recovery'
                        : dialog.type === 'onboarding'
                          ? 'First-run checklist'
                          : dialog.type === 'readiness'
                            ? 'Promotion readiness'
                            : dialog.type === 'profile'
                              ? 'Your profile'
                              : dialog.type === 'setup'
                                ? 'Organization setup'
                                : dialog.type === 'discard'
                                  ? `Discard ${dialog.key}?`
                                  : dialog.type === 'pipeline'
                                    ? 'Create a pipeline'
                                    : dialog.type === 'item'
                                      ? 'Create a work item'
                                      : 'Request conflict resolution'
          }
          busy={busy}
          onClose={() => setDialog(null)}
        >
          {dialog.type === 'retry-branch' && board ? (
            <BranchRetryReview
              item={board.items.find((item) => item.id === dialog.id)!}
              busy={busy}
              simulated={identity.demo}
              onRetry={(version) =>
                act(
                  () => post(`/items/${dialog.id}/retry-branch`, { version }),
                  true,
                )
              }
            />
          ) : dialog.type === 'reassign' && board ? (
            <ReassignmentForm
              key={dialog.id}
              board={board}
              item={board.items.find((item) => item.id === dialog.id)!}
              busy={busy}
              onSubmit={(data) =>
                act(() => post(`/items/${dialog.id}/owner`, data), true)
              }
            />
          ) : dialog.type === 'dependencies' && board ? (
            <DependenciesForm
              key={dialog.id}
              board={board}
              item={board.items.find((item) => item.id === dialog.id)!}
              busy={busy}
              onSubmit={(data) =>
                act(() => post(`/items/${dialog.id}/dependencies`, data), true)
              }
            />
          ) : dialog.type === 'deployments' && pipeline ? (
            <DeploymentPanel
              key={pipeline.id}
              pipelineId={pipeline.id}
              stages={pipeline.stages}
            />
          ) : dialog.type === 'integration-health' ? (
            <IntegrationHealthPanel pipelineId={selectedPipeline} />
          ) : dialog.type === 'worker-recovery' ? (
            <WorkerRecoveryPanel
              key={selectedPipeline}
              pipelineId={selectedPipeline}
              promotions={board?.promotions}
              onRecovered={refresh}
            />
          ) : dialog.type === 'onboarding' ? (
            <FirstRunChecklist
              pipelineId={selectedPipeline}
              onCreatePipeline={() => setDialog({ type: 'pipeline' })}
              onCreateItem={() => setDialog({ type: 'item' })}
              onPromotions={() => {
                setDialog(null);
                setTab('promotions');
              }}
            />
          ) : dialog.type === 'readiness' ? (
            <ReadinessPanel key={dialog.endpoint} endpoint={dialog.endpoint} />
          ) : dialog.type === 'profile' ? (
            <div className="profile-details">
              <h3>{identity.user.name}</h3>
              <p>{identity.user.email}</p>
              <p>{admin ? 'Administrator · Superuser' : 'Developer'}</p>
              <p>
                {manager
                  ? 'Release manager for this pipeline'
                  : 'Pipeline member'}
              </p>
            </div>
          ) : dialog.type === 'setup' ? (
            <SetupForm
              organization={organization}
              busy={busy}
              currentEmail={identity.user.email}
              simulated={identity.demo}
              onAccess={(data) => act(() => request('/users/access', data))}
              onSubmit={(data) =>
                act(() => request('/organization', data), true)
              }
              onGrant={(email) => act(() => request('/users/admin', { email }))}
            />
          ) : dialog.type === 'discard' ? (
            <div className="profile-details">
              <p>
                Discard this development work item? Open pull requests into{' '}
                {pipeline?.stages[0].branch} will be closed if its branch was
                successfully created. Its Git branch and activity history will
                be retained.
              </p>
              <button
                className="button danger"
                disabled={busy}
                onClick={() =>
                  act(() => post(`/items/${dialog.id}/discard`), true)
                }
              >
                Discard work item
              </button>
            </div>
          ) : dialog.type === 'pipeline' ? (
            <PipelineForm
              busy={busy}
              onSubmit={(data) =>
                act(async () => {
                  const p = await request<Pipeline>('/pipelines', data);
                  setSelectedPipeline(p.id);
                  setTab('members');
                }, true)
              }
            />
          ) : dialog.type === 'item' ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                act(
                  () =>
                    post('/items', {
                      key: f.get('key'),
                      title: f.get('title'),
                      type: f.get('type'),
                      dependencyIds: f.getAll('dependencyIds').map(String),
                      ...(manager ? { ownerEmail: f.get('ownerEmail') } : {}),
                    }),
                  true,
                );
              }}
            >
              <div className="work-item-guidance">
                <span>
                  Starts in In Progress ·{' '}
                  <code>{pipeline?.stages[0].branch}</code>
                </span>
                <WorkItemHelp manager={manager} />
              </div>
              <label>
                Reference key
                <input
                  name="key"
                  placeholder="WI-105 or PROJ-123"
                  required
                  pattern="[A-Za-z][A-Za-z0-9-]{1,29}"
                  maxLength={30}
                />
              </label>
              <label>
                Title
                <input
                  name="title"
                  placeholder="Add customer preferences"
                  required
                  minLength={3}
                  maxLength={140}
                />
              </label>
              <label>
                Type
                <select name="type">
                  <option value="feature">Feature</option>
                  <option value="bug">Bug fix</option>
                  <option value="task">Task</option>
                </select>
              </label>
              {manager && (
                <label>
                  Work item owner
                  <select
                    name="ownerEmail"
                    defaultValue={identity.user.email}
                    required
                    disabled={busy}
                  >
                    <option value={identity.user.email}>
                      {identity.user.email} (you)
                    </option>
                    {pipeline?.members
                      .filter((email) => email !== identity.user.email)
                      .map((email) => (
                        <option key={email} value={email}>
                          {email}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              {board && <DependencyPicker items={board.items} busy={busy} />}
              <button disabled={busy} className="button primary">
                {busy ? 'Creating…' : 'Create work item & branch'}
              </button>
            </form>
          ) : dialog.type === 'conflict' ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const message = String(
                  new FormData(e.currentTarget).get('message'),
                );
                act(
                  () =>
                    post(`/promotions/${dialog.job.id}/request-conflict`, {
                      message,
                    }),
                  true,
                );
              }}
            >
              <p>
                The request will appear in the affected work item owner's
                dashboard, with the target stage and resolution branch.
              </p>
              <label>
                Instructions
                <textarea
                  name="message"
                  required
                  minLength={5}
                  maxLength={2000}
                  defaultValue="Please resolve the conflicts on the promotion branch, apply all remaining commits in order, and submit the resolution for review."
                />
              </label>
              <button disabled={busy} className="button primary">
                Send in-app request
              </button>
            </form>
          ) : null}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </Modal>
      )}
    </div>
  );
}
function WorkItemHelp({ manager }: { manager: boolean }) {
  const id = useId(),
    element = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false),
    [pinned, setPinned] = useState(false);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!element.current?.contains(event.target as Node)) {
        setOpen(false);
        setPinned(false);
      }
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  return (
    <div
      className="work-item-help"
      ref={element}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => {
        if (!pinned && !element.current?.contains(document.activeElement))
          setOpen(false);
      }}
      onFocus={() => setOpen(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setOpen(false);
          setPinned(false);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation();
          event.preventDefault();
          setOpen(false);
          setPinned(false);
        }
      }}
    >
      <button
        type="button"
        className="help-trigger"
        aria-label="How work items work"
        aria-expanded={open}
        aria-controls={id}
        aria-describedby={open ? id : undefined}
        onClick={() => {
          setPinned(!pinned);
          setOpen(!pinned);
        }}
      >
        <span aria-hidden="true">?</span>
      </button>
      <div
        className="work-item-help-content"
        id={id}
        role="tooltip"
        hidden={!open}
      >
        <strong>How work items work</strong>
        <p>
          Track a feature, bug fix, or task. Reference keys can repeat; branch
          numbers are unique and assigned automatically.
        </p>
        <p>
          Copy the branch from its card, fetch and check it out in VS Code or
          Cursor, then commit and push. The first push with new commits opens a
          pull request automatically.
        </p>
        <p>
          {manager
            ? 'The selected member owns the work item. Share its branch name from the card.'
            : 'You own the work item.'}
        </p>
      </div>
    </div>
  );
}
function Metric({
  label,
  value,
  detail,
  accent,
}: {
  label: string;
  value: number;
  detail: string;
  accent?: boolean;
}) {
  return (
    <div className="metric">
      <span>{label}</span>
      <strong className={accent && value ? 'orange' : ''}>
        {value.toString().padStart(2, '0')}
      </strong>
      <small>{detail}</small>
    </div>
  );
}
function Modal({
  title,
  children,
  onClose,
  busy,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
  busy: boolean;
}) {
  const element = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    element.current
      ?.querySelector<HTMLInputElement>('input,textarea,select,button')
      ?.focus();
    return () => previous?.focus();
  }, []);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
      if (e.key !== 'Tab') return;
      const controls = Array.from(
        element.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],summary',
        ) ?? [],
      );
      const visible = controls.filter(
        (control) => control.getClientRects().length > 0,
      );
      const first = visible[0],
        last = visible.at(-1);
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [busy, onClose]);
  return (
    <div className="modal-backdrop">
      <section
        ref={element}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="modal-heading">
          <h2>{title}</h2>
          <button aria-label="Close dialog" disabled={busy} onClick={onClose}>
            ×
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(
  window.location.pathname === '/' &&
    new URLSearchParams(window.location.search).has('error') ? (
    <SignInRecovery
      error={new URLSearchParams(window.location.search).get('error')}
    />
  ) : (
    <App />
  ),
);

function Dropdown({
  label,
  trigger,
  children,
}: {
  label: string;
  trigger: React.ReactNode;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node))
        ref.current?.removeAttribute('open');
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && ref.current?.open) {
        ref.current.removeAttribute('open');
        ref.current.querySelector('summary')?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, []);
  return (
    <details className="dropdown" ref={ref}>
      <summary aria-label={label} title={label}>
        {trigger}
      </summary>
      <div
        className="dropdown-menu"
        onClick={(event) => {
          if ((event.target as HTMLElement).closest('a,button:not(:disabled)'))
            ref.current?.removeAttribute('open');
        }}
      >
        {children}
      </div>
    </details>
  );
}
function SetupForm({
  organization,
  busy,
  currentEmail,
  simulated,
  onSubmit,
  onGrant,
  onAccess,
}: {
  organization: Organization;
  busy: boolean;
  currentEmail: string;
  simulated: boolean;
  onSubmit: (data: unknown) => void;
  onGrant: (email: string) => void;
  onAccess: (data: {
    email: string;
    action: UserAccessAction;
    version: number;
  }) => Promise<boolean>;
}) {
  const [users, setUsers] = useState<UserDirectoryEntry[]>([]),
    [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    request<UserDirectoryEntry[]>('/users')
      .then((users) => {
        if (!controller.signal.aborted) {
          setUsers(users);
          setError('');
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [busy]);
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          onSubmit({
            name: data.get('name'),
            logoUrl: data.get('logoUrl'),
            version: organization.version,
          });
        }}
      >
        <p>
          Administrators manage organization branding and application access.
        </p>
        <label>
          Organization name
          <input
            name="name"
            defaultValue={organization.name}
            required
            maxLength={80}
          />
        </label>
        <label>
          Organization logo URL
          <input
            name="logoUrl"
            type="url"
            placeholder="https://example.com/logo.png"
            defaultValue={organization.logoUrl}
          />
        </label>
        <p className="hint">
          Use an HTTPS image URL, or leave blank to use the ReleaseStride logo.
        </p>
        <button disabled={busy} className="button primary">
          Save branding
        </button>
      </form>
      <hr />
      {error && <p role="alert">{error}</p>}
      <UserAccessList
        users={users}
        currentEmail={currentEmail}
        simulated={simulated}
        busy={busy}
        onGrant={onGrant}
        onUpdate={onAccess}
      />
    </>
  );
}
function ManagePipeline({
  pipeline,
  manager,
  busy,
  onSubmit,
}: {
  pipeline: Pipeline;
  manager: boolean;
  busy: boolean;
  onSubmit: (data: unknown) => Promise<boolean>;
}) {
  const [users, setUsers] = useState<RegisteredUser[]>([]);
  const [members, setMembers] = useState(pipeline.members);
  const [releaseManagers, setReleaseManagers] = useState(
    pipeline.releaseManagers ?? [],
  );
  const [githubLogins, setGithubLogins] = useState<Record<string, string>>(
    pipeline.memberGithubLogins ?? {},
  );
  const [identifier, setIdentifier] = useState(''),
    [candidate, setCandidate] = useState<MemberCandidate | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false),
    [lookupError, setLookupError] = useState('');
  const [inlineError, setInlineError] = useState('');
  const [error, setError] = useState(''),
    [saved, setSaved] = useState(false),
    [added, setAdded] = useState('');
  const [bulkEmails, setBulkEmails] = useState('');
  const [emailEdits, setEmailEdits] = useState<Record<string, string>>({}),
    [repositoryEmails, setRepositoryEmails] = useState<Record<number, string>>(
      {},
    );
  const [collaborators, setCollaborators] = useState<RepositoryCollaborator[]>(
    [],
  );
  const [githubLoading, setGithubLoading] = useState(true),
    [githubError, setGithubError] = useState('');
  const [githubCheckedAt, setGithubCheckedAt] = useState(''),
    [githubRefresh, setGithubRefresh] = useState(0);
  useEffect(() => {
    if (!manager) {
      setCollaborators([]);
      setGithubError('');
      setGithubCheckedAt('');
      setGithubLoading(false);
      return;
    }
    let live = true,
      timer: ReturnType<typeof setTimeout>;
    async function sync() {
      setGithubLoading(true);
      try {
        const found: RepositoryCollaborator[] = [];
        let page: number | null = 1;
        while (page !== null && live) {
          const result: CollaboratorPage = await request(
            `/pipelines/${pipeline.id}/members/github?page=${page}`,
          );
          found.push(...result.collaborators);
          page = result.nextPage;
        }
        if (live) {
          setCollaborators([
            ...new Map(found.map((person) => [person.id, person])).values(),
          ]);
          setGithubCheckedAt(new Date().toLocaleTimeString());
          setGithubError('');
        }
      } catch (e: any) {
        if (live) setGithubError(e.message);
      } finally {
        if (live) {
          setGithubLoading(false);
          timer = setTimeout(sync, 60_000);
        }
      }
    }
    sync();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [manager, pipeline.id, githubRefresh]);
  const emailField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (candidate) emailField.current?.focus();
  }, [!!candidate]);
  useEffect(() => {
    if (!manager) return;
    let live = true;
    request<RegisteredUser[]>(`/pipelines/${pipeline.id}/users`)
      .then((value) => {
        if (live) setUsers(value);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [manager, pipeline.id, pipeline.version]);

  async function findMember() {
    setLookupBusy(true);
    setLookupError('');
    setCandidate(null);
    setAdded('');
    try {
      setCandidate(
        await request<MemberCandidate>(
          `/pipelines/${pipeline.id}/members/lookup`,
          { identifier },
        ),
      );
    } catch (e: any) {
      setLookupError(e.message);
    } finally {
      setLookupBusy(false);
    }
  }
  function addMembers(emails: string[], githubLogin = '', inline = false) {
    const reportError = inline ? setInlineError : setLookupError;
    setInlineError('');
    setLookupError('');
    const normalized = [
      ...new Set(emails.map((email) => email.trim().toLowerCase())),
    ];
    if (
      !normalized.length ||
      normalized.some((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    ) {
      reportError('Enter valid sign-in email addresses.');
      return false;
    }
    if (
      normalized.length === 1 &&
      members.includes(normalized[0]) &&
      githubLogin &&
      !githubLogins[normalized[0]]
    ) {
      if (
        members.some(
          (email) =>
            githubLogins[email]?.toLowerCase() === githubLogin.toLowerCase(),
        )
      ) {
        reportError('This GitHub username is already linked to a member.');
        return false;
      }
      setGithubLogins((current) => ({
        ...current,
        [normalized[0]]: githubLogin,
      }));
      setSaved(false);
      reportError('');
      setCandidate(null);
      setIdentifier('');
      setAdded(
        `@${githubLogin} linked to ${normalized[0]}. Save above to confirm.`,
      );
      return true;
    }
    if (normalized.some((email) => members.includes(email))) {
      reportError('A member with this email is already in the list.');
      return false;
    }
    if (members.length + normalized.length > 100) {
      reportError('A pipeline can have up to 100 members.');
      return false;
    }
    if (
      githubLogin &&
      members.some(
        (email) =>
          githubLogins[email]?.toLowerCase() === githubLogin.toLowerCase(),
      )
    ) {
      reportError('This GitHub username is already linked to a member.');
      return false;
    }
    setMembers((current) => [...current, ...normalized]);
    if (githubLogin)
      setGithubLogins((current) => ({
        ...current,
        [normalized[0]]: githubLogin,
      }));
    setSaved(false);
    reportError('');
    setCandidate(null);
    setIdentifier('');
    setAdded(
      `${normalized.length === 1 ? normalized[0] : `${normalized.length} members`} added to the pending list. Save changes above to grant access.`,
    );
    return true;
  }
  const visibleAppEmails = [...new Set([...pipeline.members, ...members])];
  const unlinkedCollaborators = collaborators.filter(
    (person) =>
      !visibleAppEmails.some(
        (email) =>
          githubLogins[email]?.toLowerCase() ===
          person.githubLogin.toLowerCase(),
      ),
  );
  function memberTable(
    emails: string[],
    label: string,
    showCollaborators = false,
  ) {
    return (
      <div
        className="members-table-scroll"
        role="region"
        aria-label={label}
        tabIndex={0}
      >
        <table className="members-table">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Email</th>
              <th scope="col">Git Username</th>
              <th scope="col" className="member-checkbox-cell">
                Member
              </th>
              <th scope="col" className="member-checkbox-cell">
                Release Manager
              </th>
            </tr>
          </thead>
          <tbody>
            {emails.map((email) => {
              const user = users.find((value) => value.email === email),
                included = members.includes(email);
              const isAdmin = user?.role === 'admin';
              const githubPerson = collaborators.find(
                (person) =>
                  githubLogins[email]?.toLowerCase() ===
                  person.githubLogin.toLowerCase(),
              );
              return (
                <tr className={included ? '' : 'member-removal'} key={email}>
                  <td>
                    {user?.name && user.name !== email
                      ? user.name
                      : githubPerson?.name || (
                          <span
                            className="muted"
                            aria-label="Name not available"
                          >
                            —
                          </span>
                        )}
                  </td>
                  <td>
                    {manager ? (
                      <input
                        type="email"
                        aria-label={`Sign-in email for ${email}`}
                        value={emailEdits[email] ?? email}
                        required={included}
                        disabled={busy || !included}
                        onChange={(e) =>
                          setEmailEdits((current) => ({
                            ...current,
                            [email]: e.target.value,
                          }))
                        }
                      />
                    ) : (
                      email
                    )}
                    {!included && (
                      <small className="member-removal-note">
                        Removed when you save
                      </small>
                    )}
                  </td>
                  <td>
                    {manager ? (
                      <input
                        value={githubLogins[email] ?? ''}
                        placeholder="Optional · octocat"
                        aria-label={`GitHub username for ${email}`}
                        aria-describedby="member-access-help"
                        disabled={busy || !included}
                        pattern="[a-zA-Z0-9]([a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?"
                        maxLength={39}
                        onChange={(e) =>
                          setGithubLogins((current) => ({
                            ...current,
                            [email]: e.target.value.trim().replace(/^@/, ''),
                          }))
                        }
                      />
                    ) : githubLogins[email] ? (
                      <a
                        className="text-button"
                        href={`https://github.com/${githubLogins[email]}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        @{githubLogins[email]} ↗
                      </a>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="member-checkbox-cell">
                    <input
                      type="checkbox"
                      aria-label={`Keep ${email} in pipeline`}
                      checked={included}
                      disabled={!manager || busy}
                      onChange={(e) => {
                        setMembers((current) =>
                          e.target.checked
                            ? [...current, email]
                            : current.filter((value) => value !== email),
                        );
                        if (!e.target.checked)
                          setReleaseManagers((current) =>
                            current.filter((value) => value !== email),
                          );
                      }}
                    />
                  </td>
                  <td className="member-checkbox-cell">
                    <input
                      type="checkbox"
                      aria-label={`Release manager for ${email}`}
                      checked={!!isAdmin || releaseManagers.includes(email)}
                      disabled={!manager || busy || !included || isAdmin}
                      onChange={(e) =>
                        setReleaseManagers((current) =>
                          e.target.checked
                            ? [...current, email]
                            : current.filter((value) => value !== email),
                        )
                      }
                    />
                  </td>
                </tr>
              );
            })}
            {showCollaborators &&
              manager &&
              unlinkedCollaborators.map((person) => {
                const signInEmail = repositoryEmails[person.id] ?? person.email;
                const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
                  signInEmail.trim(),
                );
                return (
                  <tr key={`github:${person.id}`}>
                    <td>{person.name}</td>
                    <td>
                      <input
                        aria-label={`Sign-in email for GitHub collaborator ${person.githubLogin}`}
                        inputMode="email"
                        autoComplete="off"
                        placeholder={
                          person.profileUnavailable
                            ? 'Enter sign-in email'
                            : 'Email private · enter sign-in email'
                        }
                        value={signInEmail}
                        disabled={busy}
                        onChange={(e) =>
                          setRepositoryEmails((current) => ({
                            ...current,
                            [person.id]: e.target.value,
                          }))
                        }
                      />
                    </td>
                    <td>
                      <a
                        className="text-button"
                        href={`https://github.com/${person.githubLogin}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        @{person.githubLogin} ↗
                      </a>
                      <small className="muted">
                        Repository {person.repositoryRole} access
                      </small>
                    </td>
                    <td className="member-checkbox-cell">
                      <input
                        type="checkbox"
                        aria-label={`Add ${person.githubLogin} as an app member`}
                        title={
                          validEmail
                            ? 'Select to add to the pending list'
                            : 'Enter a valid sign-in email first'
                        }
                        checked={false}
                        disabled={busy || !validEmail}
                        onChange={() =>
                          addMembers([signInEmail], person.githubLogin, true)
                        }
                      />
                    </td>
                    <td className="member-checkbox-cell">
                      <input
                        type="checkbox"
                        aria-label={`Release manager for ${person.githubLogin} requires app membership`}
                        checked={false}
                        disabled
                      />
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>
    );
  }
  const pendingMembers = members.filter(
    (email) => !pipeline.members.includes(email),
  );
  return (
    <>
      <p className="hint">
        {pipeline.name} · {pipeline.repository}
      </p>
      <form
        onChange={() => setSaved(false)}
        onSubmit={async (e) => {
          e.preventDefault();
          setSaved(false);
          setError('');
          try {
            const update = memberUpdate(
              members,
              releaseManagers,
              githubLogins,
              emailEdits,
              pipeline.version,
            );
            const success = await onSubmit(update);
            setSaved(success);
            if (success) {
              setMembers(update.members);
              setReleaseManagers(update.releaseManagers);
              setGithubLogins(update.memberGithubLogins);
              setEmailEdits({});
              setAdded('');
            }
          } catch (e: any) {
            setError(e.message);
          }
        }}
      >
        <section aria-labelledby="existing-members-heading">
          <div className="members-section-heading">
            <h3 id="existing-members-heading">Existing members</h3>
            <span className="count">
              {pipeline.members.length + unlinkedCollaborators.length}
            </span>
            {manager && (
              <button
                type="button"
                className="button github-sync"
                disabled={githubLoading || busy}
                onClick={() => setGithubRefresh((value) => value + 1)}
              >
                {githubLoading ? 'Syncing GitHub…' : 'Sync GitHub'}
              </button>
            )}
          </div>
          {!manager && (
            <p className="hint">
              Ask an administrator or release manager to change access.
            </p>
          )}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          {inlineError && (
            <p className="form-error" role="alert">
              {inlineError}
            </p>
          )}
          {manager && (
            <p className="hint">
              GitHub collaborators appear automatically, including collaborators
              on an existing repository. Edit their sign-in email, select
              Member, and save to enable app membership. Release managers are
              assigned explicitly.
            </p>
          )}
          {manager && (
            <p className="hint" role="status">
              {githubLoading
                ? 'Checking repository collaborators…'
                : githubCheckedAt
                  ? `GitHub checked at ${githubCheckedAt} · Refreshes every minute`
                  : ''}
            </p>
          )}
          {githubError && (
            <p className="form-error" role="alert">
              {githubError}{' '}
              {githubCheckedAt && 'Showing the last successful sync.'}
            </p>
          )}
          {collaborators.some((person) => person.profileUnavailable) && (
            <p className="hint">
              Some GitHub profiles could not be loaded. Their repository access
              is shown; you can enter their sign-in emails manually.
            </p>
          )}
          {memberTable(
            pipeline.members,
            'Existing pipeline members and GitHub collaborators',
            true,
          )}
        </section>
        {!!pendingMembers.length && (
          <section
            className="pending-members"
            aria-labelledby="pending-members-heading"
          >
            <div className="members-section-heading">
              <h3 id="pending-members-heading">Pending additions</h3>
              <span className="count">{pendingMembers.length}</span>
            </div>
            <p className="hint">
              Review these members before saving. Access has not been granted
              yet.
            </p>
            {memberTable(pendingMembers, 'Pending pipeline members')}
          </section>
        )}
        <p id="member-access-help" className="hint">
          Email controls app sign-in. The optional GitHub username lets us grant
          or check repository write access when you save; members may need to
          accept a GitHub invitation.
        </p>
        {manager && (
          <div className="member-save">
            <p className="hint">
              Changing a saved email moves pipeline access to the new email
              after saving; existing work items keep their original owner.
              Uncheck Member to remove pipeline access. Existing GitHub
              repository access is retained.
            </p>
            {saved && (
              <p className="save-feedback" role="status">
                Members saved. Configured GitHub repository access has been
                synchronized.
              </p>
            )}
            <button
              className="button primary"
              disabled={busy || !members.length || lookupBusy}
            >
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        )}
      </form>
      {manager && (
        <section
          className="add-members-section"
          aria-labelledby="add-members-heading"
        >
          <h3 id="add-members-heading">Add new members</h3>
          <p className="hint">
            Start with an email address or GitHub username, review the details,
            then add the person to the pending list.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              findMember();
            }}
          >
            <div className="member-lookup">
              <label htmlFor="member-identifier">
                Email or GitHub username
                <input
                  id="member-identifier"
                  list="member-suggestions"
                  autoComplete="off"
                  placeholder="alex@company.com or @octocat"
                  required
                  maxLength={254}
                  value={identifier}
                  disabled={busy || lookupBusy}
                  onChange={(e) => {
                    setIdentifier(e.target.value);
                    setCandidate(null);
                    setLookupError('');
                    setAdded('');
                  }}
                />
              </label>
              <datalist id="member-suggestions">
                {users
                  .filter((user) => !members.includes(user.email))
                  .map((user) => (
                    <option key={user.email} value={user.email}>
                      {user.name}
                    </option>
                  ))}
              </datalist>
              <button
                className="button"
                disabled={busy || lookupBusy || !identifier.trim()}
              >
                {lookupBusy ? 'Finding…' : 'Find member'}
              </button>
            </div>
          </form>
          {candidate && (
            <form
              className="member-candidate"
              onSubmit={(e) => {
                e.preventDefault();
                addMembers(
                  [candidate.email],
                  candidate.githubLogin.trim().replace(/^@/, ''),
                );
              }}
            >
              <h4>Review member details</h4>
              <p className="hint">
                {candidate.name} · Confirm the email they will use to sign in.{' '}
                {candidate.githubLogin && !candidate.email
                  ? 'GitHub has no public email for this account; enter their sign-in email below.'
                  : ''}
              </p>
              <div className="form-grid">
                <label>
                  Sign-in email
                  <input
                    ref={emailField}
                    type="email"
                    required
                    maxLength={254}
                    value={candidate.email}
                    disabled={busy}
                    onChange={(e) => {
                      setCandidate({ ...candidate, email: e.target.value });
                      setLookupError('');
                    }}
                  />
                </label>
                <label>
                  GitHub username
                  <input
                    value={candidate.githubLogin}
                    placeholder="Optional · octocat"
                    pattern="[a-zA-Z0-9]([a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?"
                    maxLength={39}
                    disabled={busy}
                    onChange={(e) => {
                      setCandidate({
                        ...candidate,
                        githubLogin: e.target.value.trim().replace(/^@/, ''),
                      });
                      setLookupError('');
                    }}
                  />
                </label>
              </div>
              <p className="hint">
                A GitHub username is needed for repository access. Email alone
                grants app access.
              </p>
              <button className="button" disabled={busy}>
                Add to pending list
              </button>
            </form>
          )}
          <details className="bulk-member-toggle">
            <summary>Add multiple email addresses</summary>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (addMembers(bulkEmails.split(/[\s,;]+/).filter(Boolean)))
                  setBulkEmails('');
              }}
            >
              <label>
                Sign-in emails
                <textarea
                  value={bulkEmails}
                  required
                  disabled={busy || lookupBusy}
                  placeholder={'alex@company.com, sam@company.com'}
                  onChange={(e) => {
                    setBulkEmails(e.target.value);
                    setLookupError('');
                    setAdded('');
                  }}
                />
              </label>
              <p className="hint">
                Separate emails with commas, spaces, semicolons, or new lines.
                Add optional GitHub usernames in the pending list before saving.
                Up to 100 members per pipeline.
              </p>
              <button
                className="button"
                disabled={busy || lookupBusy || !bulkEmails.trim()}
              >
                Add to pending list
              </button>
            </form>
          </details>
          {lookupError && (
            <p className="form-error" role="alert">
              {lookupError}
            </p>
          )}
          {added && (
            <p className="save-feedback" role="status">
              {added}
            </p>
          )}
          <p className="hint">
            No app invitation email is sent. Share the app URL after saving.
          </p>
        </section>
      )}
    </>
  );
}
