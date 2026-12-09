import { useState, type FormEvent } from 'react';

export interface LoginPageProps {
  apiBaseUrl: string;
  isAuthenticating: boolean;
  authError: string | null;
  onLogin: (secret: string) => Promise<boolean>;
}

export function LoginPage({ apiBaseUrl, isAuthenticating, authError, onLogin }: LoginPageProps) {
  const [secretInput, setSecretInput] = useState('');

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    await onLogin(secretInput);
  }

  return (
    <div className="login-wrapper">
      <div className="login-card">
        <div className="brand login-brand">
          <div className="brand-mark">MR</div>
          <div>
            <div className="brand-name">ModelRelay</div>
            <div className="brand-sub">Admin Operations Console</div>
          </div>
        </div>

        <h1>Authenticate Admin Session</h1>
        <p className="login-desc">
          Enter your <code className="mono">ADMIN_SECRET</code> to inspect live gateway telemetry,
          provider circuits, teams, budgets, and API keys.
        </p>

        <form onSubmit={(e) => void handleSubmit(e)} className="login-form">
          <label htmlFor="admin-secret-input" className="form-label">
            Admin Secret
          </label>
          <input
            id="admin-secret-input"
            type="password"
            className="text-input mono"
            placeholder="Enter x-admin-secret..."
            value={secretInput}
            onChange={(e) => {
              setSecretInput(e.target.value);
            }}
            autoComplete="off"
            required
          />

          {authError ? (
            <div className="error-banner" role="alert">
              <span>{authError}</span>
            </div>
          ) : null}

          <button
            type="submit"
            className="btn btn-primary"
            disabled={isAuthenticating || secretInput.trim().length === 0}
          >
            {isAuthenticating ? 'Verifying...' : 'Sign In'}
          </button>
        </form>

        <div className="login-security-note">
          Security notice: Your credential is exchanged once for an{' '}
          <code className="mono">HttpOnly</code> server-managed session cookie; only a short-lived
          CSRF token is held in memory for this tab and nothing is persisted to{' '}
          <code className="mono">localStorage</code> or <code className="mono">sessionStorage</code>
          . Target API: <code className="mono">{apiBaseUrl || window.location.origin}</code>
        </div>
      </div>
    </div>
  );
}
