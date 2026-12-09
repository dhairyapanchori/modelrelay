import { useCallback, useEffect, useState } from 'react';
import type {
  ObservabilityProvidersResponse,
  ObservabilityRange,
  PricingResponse,
} from '@modelrelay/contracts';
import { DateRangeSelector } from '../components/DateRangeSelector.js';
import { EmptyState, ErrorBanner, LoadingState } from '../components/StateViews.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { AdminApiError, fetchPricing, fetchProviders } from '../services/admin-api.js';

export interface ProvidersPageProps {
  apiBaseUrl: string;
  adminSecret: string;
  range: ObservabilityRange;
  onRangeChange: (next: ObservabilityRange) => void;
}

export function ProvidersPage({
  apiBaseUrl,
  adminSecret,
  range,
  onRangeChange,
}: ProvidersPageProps) {
  const [data, setData] = useState<ObservabilityProvidersResponse | null>(null);
  const [pricing, setPricing] = useState<PricingResponse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [provRes, priceRes] = await Promise.all([
        fetchProviders(apiBaseUrl, adminSecret, range),
        fetchPricing(apiBaseUrl, adminSecret),
      ]);
      setData(provRes);
      setPricing(priceRes);
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to load provider status');
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl, adminSecret, range]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  return (
    <div className="page-stack">
      <div className="page-toolbar">
        <div>
          <h2>Providers & Circuit Breakers</h2>
          <p className="panel-subtitle">
            Live Redis circuit states, concurrency saturation, and active pricing versions.
          </p>
        </div>
        <div className="toolbar-actions">
          <DateRangeSelector value={range} onChange={onRangeChange} />
          <button type="button" className="btn btn-secondary" onClick={() => void loadData()}>
            Refresh
          </button>
        </div>
      </div>

      {error ? <ErrorBanner message={error} onRetry={() => void loadData()} /> : null}
      {loading && !data ? <LoadingState message="Loading provider telemetry..." /> : null}

      {data ? (
        <section className="panel">
          <div className="panel-header">
            <h2>Provider Health & Resilience</h2>
            <span className="panel-meta">{String(data.providers.length)} providers</span>
          </div>
          {data.providers.length === 0 ? (
            <EmptyState
              title="No providers found"
              description="Configure at least one provider adapter on the gateway."
            />
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Provider</th>
                  <th>Configured</th>
                  <th>Circuit</th>
                  <th>Concurrency</th>
                  <th>Reqs / Errors</th>
                  <th>Success</th>
                  <th>Avg / P95</th>
                  <th>Retries / Fallbacks</th>
                </tr>
              </thead>
              <tbody>
                {data.providers.map((p) => (
                  <tr key={p.providerId}>
                    <td className="mono">{p.providerId}</td>
                    <td>{p.configured ? 'Yes' : 'No'}</td>
                    <td>
                      <StatusBadge status={p.circuitState} />
                    </td>
                    <td className="mono">
                      {p.activeRequests}/{p.configuredConcurrency} (q:{p.queuedRequests})
                    </td>
                    <td className="mono">
                      {p.requestCount} / {p.errorCount}
                    </td>
                    <td className="mono">{p.successRate}%</td>
                    <td className="mono">
                      {p.avgLatencyMs} / {p.p95LatencyMs} ms
                    </td>
                    <td className="mono">
                      {p.retryCount} / {p.fallbackCount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ) : null}

      <section className="panel">
        <div className="panel-header">
          <h2>Active Model Pricing Catalog</h2>
          <span className="panel-meta">Decimal USD per 1M tokens</span>
        </div>
        {pricing.length === 0 ? (
          <EmptyState
            title="No pricing entries configured"
            description="Add pricing versions via POST /v1/admin/pricing to track USD spend."
          />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Provider</th>
                <th>Model</th>
                <th>Version</th>
                <th>Input / 1M</th>
                <th>Output / 1M</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {pricing.map((item) => (
                <tr key={item.id}>
                  <td className="mono">{item.providerId}</td>
                  <td className="mono">{item.modelId}</td>
                  <td className="mono">{item.version}</td>
                  <td className="mono">${item.inputPricePerMillion}</td>
                  <td className="mono">${item.outputPricePerMillion}</td>
                  <td>
                    <StatusBadge status={item.isActive ? 'ACTIVE' : 'INACTIVE'} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
