import type { LivenessResponse, ReadinessResponse } from '@modelrelay/contracts';
import { useEffect, useState } from 'react';

interface NavItem {
  label: string;
  active?: boolean;
  badge?: string;
}

const NAV_ITEMS: NavItem[] = [
  { label: 'Overview', active: true },
  { label: 'Providers', badge: 'Phase 2+' },
  { label: 'Routing Policies', badge: 'Phase 3+' },
  { label: 'API Keys', badge: 'Phase 2+' },
  { label: 'Telemetry', badge: 'Phase 4+' },
  { label: 'Settings', badge: 'Phase 2+' },
];

const PLACEHOLDER_PROVIDERS = [
  { name: 'OpenAI', adapter: 'openai', status: 'Not Configured', latency: '--' },
  { name: 'Anthropic', adapter: 'anthropic', status: 'Not Configured', latency: '--' },
  { name: 'Google Gemini', adapter: 'google', status: 'Not Configured', latency: '--' },
];

const PLACEHOLDER_METRICS = [
  { label: 'Requests (24h)', value: '--', detail: 'Placeholder — gateway routing not active' },
  { label: 'Success Rate', value: '--%', detail: 'Placeholder — telemetry pipeline pending' },
  { label: 'Avg Gateway Overhead', value: '-- ms', detail: 'Placeholder — no live traffic' },
  {
    label: 'Estimated Spend (24h)',
    value: '$0.00',
    detail: 'Placeholder — billing engine pending',
  },
];

export function App() {
  const envApiUrl = import.meta.env.VITE_API_BASE_URL as string | undefined;
  const apiBaseUrl = envApiUrl && envApiUrl.length > 0 ? envApiUrl : 'http://localhost:3001';
  const [liveness, setLiveness] = useState<LivenessResponse | null>(null);
  const [readiness, setReadiness] = useState<ReadinessResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function fetchHealth() {
      try {
        const [liveRes, readyRes] = await Promise.all([
          fetch(`${apiBaseUrl}/health/live`),
          fetch(`${apiBaseUrl}/health/ready`),
        ]);

        if (cancelled) return;

        if (liveRes.ok) {
          setLiveness((await liveRes.json()) as LivenessResponse);
        }
        if (readyRes.ok || readyRes.status === 503) {
          setReadiness((await readyRes.json()) as ReadinessResponse);
        }
        setHealthError(null);
      } catch {
        if (!cancelled) {
          setHealthError('API unreachable from browser');
        }
      }
    }

    void fetchHealth();
    return () => {
      cancelled = true;
    };
  }, [apiBaseUrl]);

  return (
    <div className="shell">
      <aside className="sidebar" aria-label="Primary navigation">
        <div className="brand">
          <div className="brand-mark">MR</div>
          <div>
            <div className="brand-name">ModelRelay</div>
            <div className="brand-tag">LLM Gateway Control Plane</div>
          </div>
        </div>

        <nav className="nav">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.label}
              type="button"
              className={`nav-item ${item.active ? 'active' : ''}`}
              aria-current={item.active ? 'page' : undefined}
            >
              <span>{item.label}</span>
              {item.badge ? <span className="nav-badge">{item.badge}</span> : null}
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div>Phase 1: Foundation Shell</div>
          <div className="mono">API: {apiBaseUrl}</div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="topbar-env">
            <span>Workspace:</span>
            <span className="mono">local-dev</span>
          </div>
          <span className="pill pill-placeholder">PHASE 1 FOUNDATION</span>
        </header>

        <main className="content">
          <div className="page-header">
            <div>
              <h1 className="page-title">Overview</h1>
              <p className="page-subtitle">
                Platform health, provider adapter boundaries, and baseline telemetry placeholders.
              </p>
            </div>
          </div>

          <div className="notice-banner" role="note">
            <strong>Phase 1 Notice:</strong> Service health probes reflect live API checks when
            connected. Provider statuses and usage/cost metrics below are{' '}
            <strong>static placeholders</strong> — provider integrations and billing are scoped for
            subsequent phases.
          </div>

          <section aria-labelledby="service-health-heading">
            <h2 id="service-health-heading" className="section-title">
              Service Health (Live Probe)
            </h2>
            <div className="grid-3">
              <div className="card">
                <div className="card-header">
                  <span className="card-label">API Gateway Process</span>
                  <span className={`pill ${liveness?.status === 'ok' ? 'pill-ok' : 'pill-warn'}`}>
                    {liveness?.status === 'ok' ? 'LIVE' : healthError ? 'UNREACHABLE' : 'CHECKING'}
                  </span>
                </div>
                <div className="card-value mono">
                  {liveness ? `${String(liveness.uptimeSeconds)}s` : '--'}
                </div>
                <div className="card-meta">
                  {healthError ??
                    (liveness ? `Service: ${liveness.service}` : 'Polling /health/live')}
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <span className="card-label">PostgreSQL (State Plane)</span>
                  <span
                    className={`pill ${
                      readiness?.checks.postgres.status === 'up' ? 'pill-ok' : 'pill-warn'
                    }`}
                  >
                    {readiness?.checks.postgres.status === 'up'
                      ? 'UP'
                      : readiness
                        ? 'DOWN'
                        : 'PENDING'}
                  </span>
                </div>
                <div className="card-value mono">
                  {readiness ? `${String(readiness.checks.postgres.latencyMs)} ms` : '--'}
                </div>
                <div className="card-meta">
                  {readiness?.checks.postgres.error ?? 'Readiness check via /health/ready'}
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <span className="card-label">Redis (Cache &amp; Rate State)</span>
                  <span
                    className={`pill ${
                      readiness?.checks.redis.status === 'up' ? 'pill-ok' : 'pill-warn'
                    }`}
                  >
                    {readiness?.checks.redis.status === 'up'
                      ? 'UP'
                      : readiness
                        ? 'DOWN'
                        : 'PENDING'}
                  </span>
                </div>
                <div className="card-value mono">
                  {readiness ? `${String(readiness.checks.redis.latencyMs)} ms` : '--'}
                </div>
                <div className="card-meta">
                  {readiness?.checks.redis.error ?? 'Readiness check via /health/ready'}
                </div>
              </div>
            </div>
          </section>

          <section aria-labelledby="usage-metrics-heading">
            <h2 id="usage-metrics-heading" className="section-title">
              Usage &amp; Cost Metrics (Placeholders)
            </h2>
            <div className="grid-4">
              {PLACEHOLDER_METRICS.map((metric) => (
                <div key={metric.label} className="card">
                  <div className="card-header">
                    <span className="card-label">{metric.label}</span>
                    <span className="pill pill-placeholder">PLACEHOLDER</span>
                  </div>
                  <div className="card-value mono">{metric.value}</div>
                  <div className="card-meta">{metric.detail}</div>
                </div>
              ))}
            </div>
          </section>

          <section aria-labelledby="provider-status-heading">
            <h2 id="provider-status-heading" className="section-title">
              Provider Status (Placeholders)
            </h2>
            <div className="table-card">
              <table className="table">
                <thead>
                  <tr>
                    <th>Provider</th>
                    <th>Adapter Boundary</th>
                    <th>Status</th>
                    <th>P95 Latency</th>
                  </tr>
                </thead>
                <tbody>
                  {PLACEHOLDER_PROVIDERS.map((provider) => (
                    <tr key={provider.adapter}>
                      <td>{provider.name}</td>
                      <td className="mono">{provider.adapter}</td>
                      <td>
                        <span className="pill pill-placeholder">
                          PLACEHOLDER — {provider.status}
                        </span>
                      </td>
                      <td className="mono">{provider.latency}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}
