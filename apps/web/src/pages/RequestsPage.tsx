import { useCallback, useEffect, useState } from 'react';
import type {
  ObservabilityRange,
  ObservabilityRequestsResponse,
  TenantResponse,
} from '@modelrelay/contracts';
import { DateRangeSelector } from '../components/DateRangeSelector.js';
import { EmptyState, ErrorBanner, LoadingState } from '../components/StateViews.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { AdminApiError, fetchRequests, fetchTenants } from '../services/admin-api.js';

export interface RequestsPageProps {
  apiBaseUrl: string;
  adminSecret: string;
  range: ObservabilityRange;
  onRangeChange: (next: ObservabilityRange) => void;
}

export function RequestsPage({ apiBaseUrl, adminSecret, range, onRangeChange }: RequestsPageProps) {
  const [tenants, setTenants] = useState<TenantResponse[]>([]);
  const [tenantId, setTenantId] = useState('');
  const [provider, setProvider] = useState('');
  const [status, setStatus] = useState<'' | 'SUCCEEDED' | 'FAILED'>('');
  const [fallbackOnly, setFallbackOnly] = useState(false);
  const [page, setPage] = useState(1);

  const [result, setResult] = useState<ObservabilityRequestsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void fetchTenants(apiBaseUrl, adminSecret)
      .then((res) => {
        setTenants(res);
      })
      .catch(() => {
        // Non-fatal for filter dropdown
      });
  }, [apiBaseUrl, adminSecret]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchRequests(apiBaseUrl, adminSecret, {
        range,
        ...(tenantId ? { tenantId } : {}),
        ...(provider ? { provider } : {}),
        ...(status ? { status } : {}),
        ...(fallbackOnly ? { fallbackUsed: true } : {}),
        page,
        pageSize: 20,
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to load request logs');
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl, adminSecret, range, tenantId, provider, status, fallbackOnly, page]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const totalPages = result
    ? Math.max(1, Math.ceil(result.pagination.total / result.pagination.pageSize))
    : 1;

  return (
    <div className="page-stack">
      <div className="page-toolbar">
        <div>
          <h2>Gateway Request Ledger</h2>
          <p className="panel-subtitle">
            Metadata-only audit log (no prompts or completions are stored or displayed).
          </p>
        </div>
        <div className="toolbar-actions">
          <DateRangeSelector
            value={range}
            onChange={(next) => {
              setPage(1);
              onRangeChange(next);
            }}
          />
          <button type="button" className="btn btn-secondary" onClick={() => void loadData()}>
            Refresh
          </button>
        </div>
      </div>

      <section className="panel filter-bar">
        <div className="filter-group">
          <label htmlFor="req-tenant-filter" className="form-label">
            Team
          </label>
          <select
            id="req-tenant-filter"
            className="text-input"
            value={tenantId}
            onChange={(e) => {
              setPage(1);
              setTenantId(e.target.value);
            }}
          >
            <option value="">All teams</option>
            {tenants.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.slug})
              </option>
            ))}
          </select>
        </div>

        <div className="filter-group">
          <label htmlFor="req-provider-filter" className="form-label">
            Provider
          </label>
          <select
            id="req-provider-filter"
            className="text-input"
            value={provider}
            onChange={(e) => {
              setPage(1);
              setProvider(e.target.value);
            }}
          >
            <option value="">All providers</option>
            <option value="openai">openai</option>
            <option value="anthropic">anthropic</option>
            <option value="mock">mock</option>
          </select>
        </div>

        <div className="filter-group">
          <label htmlFor="req-status-filter" className="form-label">
            Status
          </label>
          <select
            id="req-status-filter"
            className="text-input"
            value={status}
            onChange={(e) => {
              setPage(1);
              setStatus(e.target.value as '' | 'SUCCEEDED' | 'FAILED');
            }}
          >
            <option value="">All statuses</option>
            <option value="SUCCEEDED">SUCCEEDED</option>
            <option value="FAILED">FAILED</option>
          </select>
        </div>

        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={fallbackOnly}
            onChange={(e) => {
              setPage(1);
              setFallbackOnly(e.target.checked);
            }}
          />
          Fallback only
        </label>
      </section>

      {error ? <ErrorBanner message={error} onRetry={() => void loadData()} /> : null}
      {loading && !result ? <LoadingState message="Loading request ledger..." /> : null}

      {result ? (
        <section className="panel">
          {result.data.length === 0 ? (
            <EmptyState
              title="No matching requests"
              description="Try widening the date range or clearing filters."
            />
          ) : (
            <>
              <div className="table-scroll">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Team</th>
                      <th>Route / Provider</th>
                      <th>Attempts</th>
                      <th>Tokens</th>
                      <th>Cost (USD)</th>
                      <th>Latency</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.data.map((req) => (
                      <tr key={req.requestId}>
                        <td className="mono text-muted">
                          {new Date(req.createdAt).toLocaleString()}
                        </td>
                        <td>{req.tenantName}</td>
                        <td>
                          <div className="mono">{req.requestedModelAlias ?? req.modelId}</div>
                          <div className="mono text-muted">
                            {req.providerId}/{req.modelId}
                          </div>
                        </td>
                        <td className="mono">
                          {req.attemptCount}
                          {req.fallbackUsed ? ' (fallback)' : ''}
                        </td>
                        <td className="mono">
                          {req.inputTokens ?? '--'} / {req.outputTokens ?? '--'}
                          <div className="text-muted">{req.usageSource}</div>
                        </td>
                        <td className="mono">
                          {req.costAmount !== null ? `$${req.costAmount}` : 'Unknown'}
                        </td>
                        <td className="mono">{req.latencyMs} ms</td>
                        <td>
                          <StatusBadge status={req.status} />
                          {req.errorCode ? (
                            <div className="mono text-muted">{req.errorCode}</div>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="pagination-bar">
                <span className="panel-meta">
                  Page {result.pagination.page} of {totalPages} ({result.pagination.total} total)
                </span>
                <div className="toolbar-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={page <= 1}
                    onClick={() => {
                      setPage((p) => Math.max(1, p - 1));
                    }}
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={page >= totalPages}
                    onClick={() => {
                      setPage((p) => Math.min(totalPages, p + 1));
                    }}
                  >
                    Next
                  </button>
                </div>
              </div>
            </>
          )}
        </section>
      ) : null}
    </div>
  );
}
