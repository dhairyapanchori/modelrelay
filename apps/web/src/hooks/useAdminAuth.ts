import { useCallback, useState } from 'react';
import { AdminApiError, fetchOverview } from '../services/admin-api.js';

export interface AdminAuthState {
  adminSecret: string | null;
  isAuthenticating: boolean;
  authError: string | null;
  login: (secret: string) => Promise<boolean>;
  logout: () => void;
  clearError: () => void;
}

export function useAdminAuth(apiBaseUrl: string): AdminAuthState {
  const [adminSecret, setAdminSecret] = useState<string | null>(null);
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const login = useCallback(
    async (secret: string): Promise<boolean> => {
      const trimmed = secret.trim();
      if (!trimmed) {
        setAuthError('Admin secret is required.');
        return false;
      }

      setIsAuthenticating(true);
      setAuthError(null);
      try {
        await fetchOverview(apiBaseUrl, trimmed, '24h');
        setAdminSecret(trimmed);
        return true;
      } catch (err) {
        if (err instanceof AdminApiError) {
          setAuthError(`${err.code}: ${err.message}`);
        } else {
          setAuthError('Unable to reach ModelRelay API.');
        }
        return false;
      } finally {
        setIsAuthenticating(false);
      }
    },
    [apiBaseUrl],
  );

  const logout = useCallback(() => {
    setAdminSecret(null);
    setAuthError(null);
  }, []);

  const clearError = useCallback(() => {
    setAuthError(null);
  }, []);

  return {
    adminSecret,
    isAuthenticating,
    authError,
    login,
    logout,
    clearError,
  };
}
