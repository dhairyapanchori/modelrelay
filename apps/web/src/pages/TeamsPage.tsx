import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { TenantResponse } from '@modelrelay/contracts';
import { EmptyState, ErrorBanner, LoadingState } from '../components/StateViews.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { AdminApiError, createTenant, fetchTenants, updateTenant } from '../services/admin-api.js';

export interface TeamsPageProps {
  apiBaseUrl: string;
  adminSecret: string;
}

export function TeamsPage({ apiBaseUrl, adminSecret }: TeamsPageProps) {
  const [tenants, setTenants] = useState<TenantResponse[]>([]);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [rpm, setRpm] = useState('600');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchTenants(apiBaseUrl, adminSecret);
      setTenants(res);
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to load teams');
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl, adminSecret]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleCreate(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await createTenant(apiBaseUrl, adminSecret, {
        name: name.trim(),
        slug: slug.trim(),
        requestsPerMinute: Number(rpm) || 600,
      });
      setName('');
      setSlug('');
      await loadData();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to create team');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleStatus(tenant: TenantResponse) {
    setError(null);
    try {
      await updateTenant(apiBaseUrl, adminSecret, tenant.id, {
        status: tenant.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE',
      });
      await loadData();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to update team status');
    }
  }

  return (
    <div className="page-stack">
      <div className="page-toolbar">
        <div>
          <h2>Teams & Tenants</h2>
          <p className="panel-subtitle">
            Create isolated tenant workspaces, manage RPM limits, and suspend compromised teams.
          </p>
        </div>
      </div>

      {error ? <ErrorBanner message={error} onRetry={() => void loadData()} /> : null}

      <section className="panel">
        <div className="panel-header">
          <h2>Create Team</h2>
        </div>
        <form className="inline-form" onSubmit={(e) => void handleCreate(e)}>
          <div className="form-field">
            <label htmlFor="team-name-input" className="form-label">
              Name
            </label>
            <input
              id="team-name-input"
              className="text-input"
              placeholder="Acme Platform"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
              required
            />
          </div>
          <div className="form-field">
            <label htmlFor="team-slug-input" className="form-label">
              Slug
            </label>
            <input
              id="team-slug-input"
              className="text-input mono"
              placeholder="acme-platform"
              value={slug}
              onChange={(e) => {
                setSlug(e.target.value);
              }}
              required
            />
          </div>
          <div className="form-field">
            <label htmlFor="team-rpm-input" className="form-label">
              Requests / Min
            </label>
            <input
              id="team-rpm-input"
              type="number"
              className="text-input mono"
              value={rpm}
              onChange={(e) => {
                setRpm(e.target.value);
              }}
              min={1}
              required
            />
          </div>
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? 'Creating...' : 'Create Team'}
          </button>
        </form>
      </section>

      {loading && tenants.length === 0 ? <LoadingState message="Loading teams..." /> : null}

      <section className="panel">
        <div className="panel-header">
          <h2>Registered Teams</h2>
          <span className="panel-meta">{String(tenants.length)} teams</span>
        </div>
        {tenants.length === 0 ? (
          <EmptyState
            title="No teams yet"
            description="Use the form above to register your first team."
          />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Name / Slug</th>
                <th>Status</th>
                <th>Rate Limit</th>
                <th>Created</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {tenants.map((t) => (
                <tr key={t.id}>
                  <td>
                    <div>{t.name}</div>
                    <div className="mono text-muted">{t.slug}</div>
                  </td>
                  <td>
                    <StatusBadge status={t.status} />
                  </td>
                  <td className="mono">{t.requestsPerMinute} RPM</td>
                  <td className="mono text-muted">{new Date(t.createdAt).toLocaleDateString()}</td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => void handleToggleStatus(t)}
                    >
                      {t.status === 'ACTIVE' ? 'Suspend' : 'Reactivate'}
                    </button>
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
