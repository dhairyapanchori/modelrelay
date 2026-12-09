import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { ApiKeyMetadata, CreateApiKeyResponse, TenantResponse } from '@modelrelay/contracts';
import { EmptyState, ErrorBanner, LoadingState } from '../components/StateViews.js';
import { StatusBadge } from '../components/StatusBadge.js';
import {
  AdminApiError,
  createApiKey,
  fetchApiKeys,
  fetchTenants,
  revokeApiKey,
} from '../services/admin-api.js';

export interface ApiKeysPageProps {
  apiBaseUrl: string;
  adminSecret: string;
}

export function ApiKeysPage({ apiBaseUrl, adminSecret }: ApiKeysPageProps) {
  const [tenants, setTenants] = useState<TenantResponse[]>([]);
  const [selectedTenantId, setSelectedTenantId] = useState('');
  const [keys, setKeys] = useState<ApiKeyMetadata[]>([]);
  const [keyName, setKeyName] = useState('');
  const [keyRpm, setKeyRpm] = useState('60');
  const [newlyCreatedKey, setNewlyCreatedKey] = useState<CreateApiKeyResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    void fetchTenants(apiBaseUrl, adminSecret)
      .then((res) => {
        setTenants(res);
        if (res.length > 0) {
          setSelectedTenantId(res[0]?.id ?? '');
        }
      })
      .catch((err: unknown) => {
        setError(err instanceof AdminApiError ? err.message : 'Failed to load teams');
      })
      .finally(() => {
        setLoading(false);
      });
  }, [apiBaseUrl, adminSecret]);

  const loadKeys = useCallback(async () => {
    if (!selectedTenantId) return;
    setError(null);
    try {
      const res = await fetchApiKeys(apiBaseUrl, adminSecret, selectedTenantId);
      setKeys(res);
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to load API keys');
    }
  }, [apiBaseUrl, adminSecret, selectedTenantId]);

  useEffect(() => {
    void loadKeys();
  }, [loadKeys]);

  async function handleCreateKey(event: FormEvent) {
    event.preventDefault();
    if (!selectedTenantId) return;
    setCreating(true);
    setError(null);
    try {
      const created = await createApiKey(apiBaseUrl, adminSecret, selectedTenantId, {
        name: keyName.trim(),
        requestsPerMinute: Number(keyRpm) || 60,
      });
      setNewlyCreatedKey(created);
      setKeyName('');
      await loadKeys();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to create API key');
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke(apiKeyId: string) {
    setError(null);
    try {
      await revokeApiKey(apiBaseUrl, adminSecret, apiKeyId);
      await loadKeys();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to revoke API key');
    }
  }

  return (
    <div className="page-stack">
      <div className="page-toolbar">
        <div>
          <h2>API Keys</h2>
          <p className="panel-subtitle">
            Issue scoped tenant keys. Full secrets are displayed once at creation and never stored
            in plaintext.
          </p>
        </div>
      </div>

      {error ? <ErrorBanner message={error} onRetry={() => void loadKeys()} /> : null}
      {loading && tenants.length === 0 ? <LoadingState message="Loading teams..." /> : null}

      {newlyCreatedKey ? (
        <section className="panel secret-reveal" role="status" aria-live="polite">
          <div className="panel-header">
            <h2>New API Key Created (Shown Once)</h2>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setNewlyCreatedKey(null);
              }}
            >
              Dismiss
            </button>
          </div>
          <p className="panel-subtitle">
            Copy this key now. You will not be able to view the full secret again after dismissing.
          </p>
          <code className="secret-box mono">{newlyCreatedKey.apiKey}</code>
        </section>
      ) : null}

      {!loading && tenants.length === 0 ? (
        <EmptyState
          title="No teams available"
          description="Create a team first under the Teams tab before issuing API keys."
        />
      ) : (
        <>
          <section className="panel filter-bar">
            <div className="filter-group">
              <label htmlFor="keys-tenant-select" className="form-label">
                Team
              </label>
              <select
                id="keys-tenant-select"
                className="text-input"
                value={selectedTenantId}
                onChange={(e) => {
                  setNewlyCreatedKey(null);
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

          <section className="panel">
            <div className="panel-header">
              <h2>Generate API Key</h2>
            </div>
            <form className="inline-form" onSubmit={(e) => void handleCreateKey(e)}>
              <div className="form-field">
                <label htmlFor="key-name-input" className="form-label">
                  Key Label
                </label>
                <input
                  id="key-name-input"
                  className="text-input"
                  placeholder="Production Backend"
                  value={keyName}
                  onChange={(e) => {
                    setKeyName(e.target.value);
                  }}
                  required
                />
              </div>
              <div className="form-field">
                <label htmlFor="key-rpm-input" className="form-label">
                  RPM Override
                </label>
                <input
                  id="key-rpm-input"
                  type="number"
                  className="text-input mono"
                  value={keyRpm}
                  onChange={(e) => {
                    setKeyRpm(e.target.value);
                  }}
                  min={1}
                />
              </div>
              <button type="submit" className="btn btn-primary" disabled={creating}>
                {creating ? 'Generating...' : 'Generate Key'}
              </button>
            </form>
          </section>

          <section className="panel">
            <div className="panel-header">
              <h2>Issued Keys</h2>
              <span className="panel-meta">{String(keys.length)} keys</span>
            </div>
            {keys.length === 0 ? (
              <EmptyState
                title="No keys issued"
                description="Generate a key for this team above."
              />
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Label</th>
                    <th>Prefix</th>
                    <th>Status</th>
                    <th>Limit</th>
                    <th>Last Used</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {keys.map((k) => (
                    <tr key={k.id}>
                      <td>{k.name}</td>
                      <td className="mono">{k.keyPrefix}</td>
                      <td>
                        <StatusBadge status={k.status} />
                      </td>
                      <td className="mono">{k.requestsPerMinute ?? 'Default'} RPM</td>
                      <td className="mono text-muted">
                        {k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString() : 'Never'}
                      </td>
                      <td>
                        {k.status === 'ACTIVE' ? (
                          <button
                            type="button"
                            className="btn btn-danger"
                            onClick={() => void handleRevoke(k.id)}
                          >
                            Revoke
                          </button>
                        ) : (
                          <span className="text-muted">Revoked</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}
    </div>
  );
}
