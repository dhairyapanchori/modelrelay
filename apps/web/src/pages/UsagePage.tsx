import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { TenantBudgetSummary, TenantResponse } from '@modelrelay/contracts';
import { EmptyState, ErrorBanner, LoadingState } from '../components/StateViews.js';
import {
  AdminApiError,
  fetchTenantBudget,
  fetchTenants,
  updateTenantBudget,
} from '../services/admin-api.js';

export interface UsagePageProps {
  apiBaseUrl: string;
  adminSecret: string;
}

export function UsagePage({ apiBaseUrl, adminSecret }: UsagePageProps) {
  const [tenants, setTenants] = useState<TenantResponse[]>([]);
  const [selectedTenantId, setSelectedTenantId] = useState('');
  const [budget, setBudget] = useState<TenantBudgetSummary | null>(null);
  const [dailyInput, setDailyInput] = useState('');
  const [monthlyInput, setMonthlyInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadTenants = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchTenants(apiBaseUrl, adminSecret);
      setTenants(res);
      if (res.length > 0 && !selectedTenantId) {
        setSelectedTenantId(res[0]?.id ?? '');
      }
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to load teams');
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl, adminSecret, selectedTenantId]);

  const loadBudget = useCallback(async () => {
    if (!selectedTenantId) return;
    setError(null);
    try {
      const summary = await fetchTenantBudget(apiBaseUrl, adminSecret, selectedTenantId);
      setBudget(summary);
      setDailyInput(summary.dailyBudgetUsd ?? '');
      setMonthlyInput(summary.monthlyBudgetUsd ?? '');
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to load tenant budget');
    }
  }, [apiBaseUrl, adminSecret, selectedTenantId]);

  useEffect(() => {
    void loadTenants();
  }, [loadTenants]);

  useEffect(() => {
    void loadBudget();
  }, [loadBudget]);

  async function handleSaveBudget(event: FormEvent) {
    event.preventDefault();
    if (!selectedTenantId) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await updateTenantBudget(apiBaseUrl, adminSecret, selectedTenantId, {
        dailyBudgetUsd: dailyInput.trim() === '' ? null : dailyInput.trim(),
        monthlyBudgetUsd: monthlyInput.trim() === '' ? null : monthlyInput.trim(),
      });
      setBudget(updated);
      setNotice('Budget limits updated.');
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to update budget');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="page-stack">
      <div className="page-toolbar">
        <div>
          <h2>Usage & Budget Controls</h2>
          <p className="panel-subtitle">
            Inspect active UTC daily/monthly reservations and configure team spending caps.
          </p>
        </div>
      </div>

      {error ? <ErrorBanner message={error} onRetry={() => void loadBudget()} /> : null}
      {notice ? <div className="notice-banner">{notice}</div> : null}
      {loading && tenants.length === 0 ? <LoadingState message="Loading teams..." /> : null}

      {!loading && tenants.length === 0 ? (
        <EmptyState
          title="No teams available"
          description="Create a team first to manage daily and monthly USD budgets."
        />
      ) : (
        <>
          <section className="panel filter-bar">
            <div className="filter-group">
              <label htmlFor="budget-tenant-select" className="form-label">
                Select Team
              </label>
              <select
                id="budget-tenant-select"
                className="text-input"
                value={selectedTenantId}
                onChange={(e) => {
                  setNotice(null);
                  setSelectedTenantId(e.target.value);
                }}
              >
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.slug})
                  </option>
                ))}
              </select>
            </div>
          </section>

          {budget ? (
            <div className="grid-2">
              <section className="panel">
                <div className="panel-header">
                  <h2>Current Period Utilization</h2>
                  <span className="panel-meta mono">UTC</span>
                </div>
                <div className="budget-block">
                  <div className="budget-row">
                    <span>Daily Limit</span>
                    <strong className="mono">
                      {budget.dailyBudgetUsd ? `$${budget.dailyBudgetUsd}` : 'Unbounded'}
                    </strong>
                  </div>
                  <div className="budget-row text-muted">
                    <span>Spent / Reserved</span>
                    <span className="mono">
                      ${budget.dailySpentUsd} / ${budget.dailyReservedUsd}
                    </span>
                  </div>
                  <div className="budget-row text-muted">
                    <span>Remaining / Used</span>
                    <span className="mono">
                      {budget.dailyRemainingUsd ? `$${budget.dailyRemainingUsd}` : '--'} (
                      {budget.dailyUsagePercent ? `${budget.dailyUsagePercent}%` : 'n/a'})
                    </span>
                  </div>
                </div>

                <div className="budget-block">
                  <div className="budget-row">
                    <span>Monthly Limit</span>
                    <strong className="mono">
                      {budget.monthlyBudgetUsd ? `$${budget.monthlyBudgetUsd}` : 'Unbounded'}
                    </strong>
                  </div>
                  <div className="budget-row text-muted">
                    <span>Spent / Reserved</span>
                    <span className="mono">
                      ${budget.monthlySpentUsd} / ${budget.monthlyReservedUsd}
                    </span>
                  </div>
                  <div className="budget-row text-muted">
                    <span>Remaining / Used</span>
                    <span className="mono">
                      {budget.monthlyRemainingUsd ? `$${budget.monthlyRemainingUsd}` : '--'} (
                      {budget.monthlyUsagePercent ? `${budget.monthlyUsagePercent}%` : 'n/a'})
                    </span>
                  </div>
                </div>
              </section>

              <section className="panel">
                <div className="panel-header">
                  <h2>Configure Budget Caps</h2>
                  <span className="panel-meta">Leave blank for unbounded</span>
                </div>
                <form className="form-stack" onSubmit={(e) => void handleSaveBudget(e)}>
                  <div className="form-field">
                    <label htmlFor="daily-budget-input" className="form-label">
                      Daily Budget (USD)
                    </label>
                    <input
                      id="daily-budget-input"
                      type="text"
                      className="text-input mono"
                      placeholder="e.g. 25.00"
                      value={dailyInput}
                      onChange={(e) => {
                        setDailyInput(e.target.value);
                      }}
                    />
                  </div>
                  <div className="form-field">
                    <label htmlFor="monthly-budget-input" className="form-label">
                      Monthly Budget (USD)
                    </label>
                    <input
                      id="monthly-budget-input"
                      type="text"
                      className="text-input mono"
                      placeholder="e.g. 500.00"
                      value={monthlyInput}
                      onChange={(e) => {
                        setMonthlyInput(e.target.value);
                      }}
                    />
                  </div>
                  <button type="submit" className="btn btn-primary" disabled={saving}>
                    {saving ? 'Saving...' : 'Save Budget'}
                  </button>
                </form>
              </section>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
