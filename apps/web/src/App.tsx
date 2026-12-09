import { useEffect, useState } from 'react';
import type {
  LivenessResponse,
  ObservabilityRange,
  ReadinessResponse,
} from '@modelrelay/contracts';
import { useAdminAuth } from './hooks/useAdminAuth.js';
import { ApiKeysPage } from './pages/ApiKeysPage.js';
import { LoginPage } from './pages/LoginPage.js';
import { OverviewPage } from './pages/OverviewPage.js';
import { ProvidersPage } from './pages/ProvidersPage.js';
import { RequestsPage } from './pages/RequestsPage.js';
import { TeamsPage } from './pages/TeamsPage.js';
import { UsagePage } from './pages/UsagePage.js';
import { fetchHealth, getDefaultApiBaseUrl } from './services/admin-api.js';

type DashboardTab = 'overview' | 'providers' | 'requests' | 'usage' | 'teams' | 'keys';

const NAV_TABS: Array<{ id: DashboardTab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'providers', label: 'Providers' },
  { id: 'requests', label: 'Requests' },
  { id: 'usage', label: 'Usage & Budgets' },
  { id: 'teams', label: 'Teams' },
  { id: 'keys', label: 'API Keys' },
];

export interface AppProps {
  apiBaseUrl?: string;
}

export function App({ apiBaseUrl: propApiBaseUrl }: AppProps) {
  const apiBaseUrl = propApiBaseUrl ?? getDefaultApiBaseUrl();
  const { authenticated, csrfToken, isAuthenticating, authError, login, logout } =
    useAdminAuth(apiBaseUrl);

  const [activeTab, setActiveTab] = useState<DashboardTab>('overview');
  const [range, setRange] = useState<ObservabilityRange>('24h');
  const [liveness, setLiveness] = useState<LivenessResponse | null>(null);
  const [readiness, setReadiness] = useState<ReadinessResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function loadHealth() {
      try {
        const res = await fetchHealth(apiBaseUrl);
        if (cancelled) return;
        setLiveness(res.liveness);
        setReadiness(res.readiness);
        setHealthError(null);
      } catch {
        if (!cancelled) {
          setHealthError('API unreachable');
        }
      }
    }
    void loadHealth();
    return () => {
      cancelled = true;
    };
  }, [apiBaseUrl]);

  if (!authenticated) {
    return (
      <LoginPage
        apiBaseUrl={apiBaseUrl}
        isAuthenticating={isAuthenticating}
        authError={authError}
        onLogin={login}
      />
    );
  }

  return (
    <div className="shell">
      <aside className="sidebar" aria-label="Primary navigation">
        <div className="brand">
          <div className="brand-mark">MR</div>
          <div>
            <div className="brand-name">ModelRelay</div>
            <div className="brand-sub">Admin Console</div>
          </div>
        </div>

        <nav className="nav-list">
          {NAV_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`nav-btn ${activeTab === tab.id ? 'active' : ''}`}
              aria-current={activeTab === tab.id ? 'page' : undefined}
              onClick={() => {
                setActiveTab(tab.id);
              }}
            >
              {tab.label}
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="health-summary">
            <div>
              API: <span className="mono">{healthError ?? liveness?.status ?? 'checking'}</span>
            </div>
            <div>
              DB/Redis:{' '}
              <span className="mono">
                {readiness
                  ? `${readiness.checks.postgres.status}/${readiness.checks.redis.status}`
                  : 'checking'}
              </span>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-full"
            onClick={() => void logout()}
          >
            Sign Out
          </button>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div>
            <h1 className="page-title">
              {NAV_TABS.find((t) => t.id === activeTab)?.label ?? 'ModelRelay'}
            </h1>
            <span className="panel-subtitle mono">{apiBaseUrl}</span>
          </div>
          <div className="topbar-status">
            <span className={`status-pill ${readiness?.status === 'ready' ? 'ok' : 'warn'}`}>
              {readiness?.status === 'ready' ? 'System Ready' : (healthError ?? 'Checking Health')}
            </span>
          </div>
        </header>

        <div className="page-container">
          {activeTab === 'overview' ? (
            <OverviewPage
              apiBaseUrl={apiBaseUrl}
              csrfToken={csrfToken}
              range={range}
              onRangeChange={setRange}
            />
          ) : null}
          {activeTab === 'providers' ? (
            <ProvidersPage
              apiBaseUrl={apiBaseUrl}
              csrfToken={csrfToken}
              range={range}
              onRangeChange={setRange}
            />
          ) : null}
          {activeTab === 'requests' ? (
            <RequestsPage
              apiBaseUrl={apiBaseUrl}
              csrfToken={csrfToken}
              range={range}
              onRangeChange={setRange}
            />
          ) : null}
          {activeTab === 'usage' ? (
            <UsagePage apiBaseUrl={apiBaseUrl} csrfToken={csrfToken} />
          ) : null}
          {activeTab === 'teams' ? (
            <TeamsPage apiBaseUrl={apiBaseUrl} csrfToken={csrfToken} />
          ) : null}
          {activeTab === 'keys' ? (
            <ApiKeysPage apiBaseUrl={apiBaseUrl} csrfToken={csrfToken} />
          ) : null}
        </div>
      </main>
    </div>
  );
}
