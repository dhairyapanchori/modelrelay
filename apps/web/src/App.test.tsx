import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { MetricCard } from './components/MetricCard.js';
import { EmptyState, ErrorBanner } from './components/StateViews.js';
import { StatusBadge } from './components/StatusBadge.js';
import { TimeSeriesChart } from './components/TimeSeriesChart.js';
import { LoginPage } from './pages/LoginPage.js';
import {
  AdminApiError,
  adminLogin,
  createApiKey,
  fetchOverview,
  fetchProviders,
  fetchRequests,
  fetchTenantBudget,
  revokeApiKey,
} from './services/admin-api.js';

describe('ModelRelay Admin Dashboard', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders authentication screen when unauthenticated with session-cookie security notice', () => {
    const html = renderToStaticMarkup(<App apiBaseUrl="http://localhost:3001" />);
    expect(html).toContain('ModelRelay');
    expect(html).toContain('Authenticate Admin Session');
    expect(html).toContain('ADMIN_SECRET');
    expect(html).toContain('HttpOnly');
    expect(html).not.toContain('PLACEHOLDER');
  });

  it('renders login error banner cleanly', () => {
    const html = renderToStaticMarkup(
      <LoginPage
        apiBaseUrl="http://localhost:3001"
        isAuthenticating={false}
        authError="UNAUTHORIZED: Invalid admin secret"
        onLogin={() => Promise.resolve(false)}
      />,
    );
    expect(html).toContain('UNAUTHORIZED: Invalid admin secret');
    expect(html).toContain('Sign In');
  });

  it('renders KPI cards, status badges, SVG timeseries chart, empty and error states', () => {
    const cardHtml = renderToStaticMarkup(
      <MetricCard label="Known Spend (USD)" value="$1.25" detail="All requests priced" />,
    );
    expect(cardHtml).toContain('Known Spend (USD)');
    expect(cardHtml).toContain('$1.25');

    const badgeHtml = renderToStaticMarkup(<StatusBadge status="UNKNOWN" />);
    expect(badgeHtml).toContain('UNKNOWN');

    const chartHtml = renderToStaticMarkup(
      <TimeSeriesChart
        title="Request Volume"
        primaryLabel="Requests"
        secondaryLabel="Failed"
        points={[
          { label: '12-09 10:00', primaryValue: 40, secondaryValue: 2 },
          { label: '12-09 11:00', primaryValue: 55, secondaryValue: 1 },
        ]}
      />,
    );
    expect(chartHtml).toContain('<svg');
    expect(chartHtml).toContain('Request Volume');

    const emptyHtml = renderToStaticMarkup(
      <EmptyState title="No data in selected range" description="Send gateway traffic." />,
    );
    expect(emptyHtml).toContain('No data in selected range');

    const errHtml = renderToStaticMarkup(<ErrorBanner message="Failed to load overview" />);
    expect(errHtml).toContain('Failed to load overview');
  });

  it('uses credentials: include, sends x-csrf-token only on mutations, and never sends x-admin-secret after login', async () => {
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(init?.credentials).toBe('include');
      expect(headers.get('x-admin-secret')).toBeNull();
      expect(url).not.toContain('csrf-token-value');

      if (url.includes('/v1/admin/auth/login')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              authenticated: true,
              csrfToken: 'csrf-token-value',
              expiresAt: '2026-12-09T19:00:00.000Z',
            }),
            { status: 200 },
          ),
        );
      }

      if (init?.method === 'POST' || init?.method === 'DELETE' || init?.method === 'PATCH') {
        expect(headers.get('x-csrf-token')).toBe('csrf-token-value');
      } else {
        expect(headers.get('x-csrf-token')).toBeNull();
      }

      if (url.includes('/observability/overview')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              range: '24h',
              periodStart: '2026-12-08T18:00:00.000Z',
              periodEnd: '2026-12-09T18:00:00.000Z',
              totalRequests: 12,
              successfulRequests: 11,
              failedRequests: 1,
              successRate: 91.67,
              errorRate: 8.33,
              fallbackCount: 2,
              fallbackRate: 16.67,
              reportedInputTokens: 1200,
              reportedOutputTokens: 600,
              estimatedTokens: 100,
              knownTotalCostUsd: '0.045',
              unknownCostRequests: 0,
              avgLatencyMs: 140,
              p50LatencyMs: 120,
              p95LatencyMs: 280,
              activeTenants: 1,
              configuredProviders: ['mock', 'openai'],
              providerBreakdown: [],
              teamBreakdown: [],
            }),
            { status: 200 },
          ),
        );
      }

      if (url.includes('/observability/providers')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              providers: [
                {
                  providerId: 'openai',
                  configured: true,
                  circuitState: 'CLOSED',
                  activeRequests: 0,
                  queuedRequests: 0,
                  configuredConcurrency: 10,
                  requestCount: 10,
                  errorCount: 0,
                  successRate: 100,
                  avgLatencyMs: 150,
                  p95LatencyMs: 280,
                  retryCount: 1,
                  fallbackCount: 0,
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }

      if (url.includes('/observability/requests')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: [],
              pagination: { page: 1, pageSize: 20, total: 0 },
            }),
            { status: 200 },
          ),
        );
      }

      if (url.includes('/api-keys') && init?.method === 'POST') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: 'k1',
              name: 'CI Key',
              apiKey: 'mr_live_abc.secret',
              prefix: 'mr_live_abc',
              status: 'ACTIVE',
              requestsPerMinute: 60,
              expiresAt: null,
              createdAt: '2026-12-09T18:00:00.000Z',
            }),
            { status: 201 },
          ),
        );
      }

      if (url.includes('/v1/admin/api-keys/') && init?.method === 'DELETE') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: 'k1',
              name: 'CI Key',
              keyPrefix: 'mr_live_abc',
              status: 'REVOKED',
              requestsPerMinute: 60,
              expiresAt: null,
              lastUsedAt: null,
              createdAt: '2026-12-09T18:00:00.000Z',
              revokedAt: '2026-12-09T18:05:00.000Z',
            }),
            { status: 200 },
          ),
        );
      }

      if (url.includes('/budgets')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: { code: 'UNAUTHORIZED', message: 'Invalid admin secret' },
            }),
            { status: 401 },
          ),
        );
      }

      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    vi.stubGlobal('fetch', fetchMock);

    const session = await adminLogin('http://localhost:3001', 'bootstrap-secret');
    expect(session.authenticated).toBe(true);

    const overview = await fetchOverview('http://localhost:3001', 'csrf-token-value', '24h');
    expect(overview.knownTotalCostUsd).toBe('0.045');

    const providers = await fetchProviders('http://localhost:3001', 'csrf-token-value', '24h');
    expect(providers.providers[0]?.circuitState).toBe('CLOSED');

    const requests = await fetchRequests('http://localhost:3001', 'csrf-token-value', {
      status: 'FAILED',
      fallbackUsed: true,
    });
    expect(requests.pagination.total).toBe(0);

    const createdKey = await createApiKey('http://localhost:3001', 'csrf-token-value', 't1', {
      name: 'CI Key',
    });
    expect(createdKey.apiKey).toBe('mr_live_abc.secret');

    const revokedKey = await revokeApiKey('http://localhost:3001', 'csrf-token-value', 'k1');
    expect(revokedKey.status).toBe('REVOKED');

    await expect(
      fetchTenantBudget('http://localhost:3001', 'csrf-token-value', 't1'),
    ).rejects.toBeInstanceOf(AdminApiError);
  });
});
