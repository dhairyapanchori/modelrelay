import { useCallback, useEffect, useState } from 'react';
import type {
  ObservabilityOverview,
  ObservabilityRange,
  ObservabilityTimeseriesResponse,
} from '@modelrelay/contracts';
import { DateRangeSelector } from '../components/DateRangeSelector.js';
import { MetricCard } from '../components/MetricCard.js';
import { EmptyState, ErrorBanner, LoadingState } from '../components/StateViews.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { TimeSeriesChart } from '../components/TimeSeriesChart.js';
import { AdminApiError, fetchOverview, fetchTimeseries } from '../services/admin-api.js';

export interface OverviewPageProps {
  apiBaseUrl: string;
  adminSecret: string;
  range: ObservabilityRange;
  onRangeChange: (next: ObservabilityRange) => void;
}

export function OverviewPage({ apiBaseUrl, adminSecret, range, onRangeChange }: OverviewPageProps) {
  const [overview, setOverview] = useState<ObservabilityOverview | null>(null);
  const [timeseries, setTimeseries] = useState<ObservabilityTimeseriesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ov, ts] = await Promise.all([
        fetchOverview(apiBaseUrl, adminSecret, range),
        fetchTimeseries(apiBaseUrl, adminSecret, range),
      ]);
      setOverview(ov);
      setTimeseries(ts);
    } catch (err) {
      setError(
        err instanceof AdminApiError ? err.message : 'Failed to load observability overview',
      );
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
          <h2>Gateway Overview</h2>
          <p className="panel-subtitle">
            Aggregated directly from PostgreSQL usage ledger and active resilience state.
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
      {loading && !overview ? <LoadingState message="Loading gateway metrics..." /> : null}

      {overview ? (
        <>
          <section className="metrics-grid" aria-label="Gateway KPIs">
            <MetricCard
              label={`Requests (${overview.range})`}
              value={String(overview.totalRequests)}
              detail={`${String(overview.successfulRequests)} succeeded / ${String(overview.failedRequests)} failed`}
            />
            <MetricCard
              label="Success Rate"
              value={`${String(overview.successRate)}%`}
              detail={`Error rate: ${String(overview.errorRate)}%`}
            />
            <MetricCard
              label="Fallback Rate"
              value={`${String(overview.fallbackRate)}%`}
              detail={`${String(overview.fallbackCount)} routed via fallback`}
            />
            <MetricCard
              label="Latency (Avg / P95)"
              value={`${String(overview.avgLatencyMs)} ms`}
              detail={`P50: ${String(overview.p50LatencyMs)} ms | P95: ${String(overview.p95LatencyMs)} ms`}
            />
            <MetricCard
              label="Known Spend (USD)"
              value={`$${overview.knownTotalCostUsd}`}
              detail={
                overview.unknownCostRequests > 0
                  ? `${String(overview.unknownCostRequests)} requests have unknown cost`
                  : 'All requests priced'
              }
            />
            <MetricCard
              label="Reported Tokens"
              value={String(overview.reportedInputTokens + overview.reportedOutputTokens)}
              detail={`In: ${String(overview.reportedInputTokens)} | Out: ${String(overview.reportedOutputTokens)} | Est: ${String(overview.estimatedTokens)}`}
            />
          </section>

          {timeseries ? (
            <div className="grid-2">
              <TimeSeriesChart
                title="Request Volume & Failures"
                subtitle={`Bucketed by ${timeseries.bucketInterval} (UTC)`}
                primaryLabel="Requests"
                secondaryLabel="Failed"
                points={timeseries.points.map((pt) => ({
                  label: pt.bucketStart.slice(5, 16).replace('T', ' '),
                  primaryValue: pt.requestCount,
                  secondaryValue: pt.failedRequests,
                }))}
              />
              <TimeSeriesChart
                title="Average vs P95 Latency"
                subtitle={`Bucketed by ${timeseries.bucketInterval} (UTC)`}
                primaryLabel="Avg ms"
                secondaryLabel="P95 ms"
                unit=" ms"
                points={timeseries.points.map((pt) => ({
                  label: pt.bucketStart.slice(5, 16).replace('T', ' '),
                  primaryValue: pt.avgLatencyMs,
                  secondaryValue: pt.p95LatencyMs,
                }))}
              />
            </div>
          ) : null}

          <div className="grid-2">
            <section className="panel">
              <div className="panel-header">
                <h2>Provider & Model Breakdown</h2>
                <span className="panel-meta">{overview.configuredProviders.join(', ')}</span>
              </div>
              {overview.providerBreakdown.length === 0 ? (
                <EmptyState
                  title="No provider traffic recorded"
                  description="Provider breakdown appears once gateway completions run."
                />
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>Provider / Model</th>
                      <th>Reqs</th>
                      <th>Success</th>
                      <th>P95</th>
                      <th>Known Spend</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview.providerBreakdown.map((row) => (
                      <tr key={`${row.providerId}:${row.modelId}`}>
                        <td>
                          <div>{row.providerId}</div>
                          <div className="mono text-muted">{row.modelId}</div>
                        </td>
                        <td className="mono">{row.requests}</td>
                        <td className="mono">{row.successRate}%</td>
                        <td className="mono">{row.p95LatencyMs} ms</td>
                        <td className="mono">${row.knownSpendUsd}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section className="panel">
              <div className="panel-header">
                <h2>Team Usage & Budgets</h2>
                <span className="panel-meta">{String(overview.activeTenants)} active teams</span>
              </div>
              {overview.teamBreakdown.length === 0 ? (
                <EmptyState
                  title="No teams created"
                  description="Create a team under the Teams tab to start issuing API keys."
                />
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>Team</th>
                      <th>Status</th>
                      <th>Reqs</th>
                      <th>Known Spend</th>
                      <th>Daily Budget</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview.teamBreakdown.map((team) => (
                      <tr key={team.tenantId}>
                        <td>
                          <div>{team.tenantName}</div>
                          <div className="mono text-muted">{team.tenantSlug}</div>
                        </td>
                        <td>
                          <StatusBadge status={team.status} />
                        </td>
                        <td className="mono">{team.requests}</td>
                        <td className="mono">${team.knownSpendUsd}</td>
                        <td className="mono">
                          {team.dailyBudgetUsd ? `$${team.dailyBudgetUsd}` : 'Unbounded'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          </div>
        </>
      ) : null}
    </div>
  );
}
