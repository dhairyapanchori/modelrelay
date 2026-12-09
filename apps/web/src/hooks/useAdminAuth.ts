import { useCallback, useRef, useState } from 'react';
import { AdminApiError, adminLogin, adminLogout } from '../services/admin-api.js';

export interface AdminAuthState {
  authenticated: boolean;
  csrfToken: string | null;
  isAuthenticating: boolean;
  authError: string | null;
  login: (secret: string) => Promise<boolean>;
  logout: () => Promise<void>;
  clearError: () => void;
  getAbortSignal: () => AbortSignal;
}

export function useAdminAuth(apiBaseUrl: string): AdminAuthState {
  const [authenticated, setAuthenticated] = useState(false);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController>(new AbortController());

  const getAbortSignal = useCallback((): AbortSignal => abortControllerRef.current.signal, []);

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
        const session = await adminLogin(apiBaseUrl, trimmed);
        abortControllerRef.current = new AbortController();
        setCsrfToken(session.csrfToken);
        setAuthenticated(session.authenticated);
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

  const logout = useCallback(async (): Promise<void> => {
    abortControllerRef.current.abort();
    const tokenSnapshot = csrfToken;
    setAuthenticated(false);
    setCsrfToken(null);
    setAuthError(null);
    try {
      await adminLogout(apiBaseUrl, tokenSnapshot);
    } catch {
      // Clear local session state even if network logout fails
    } finally {
      abortControllerRef.current = new AbortController();
    }
  }, [apiBaseUrl, csrfToken]);

  const clearError = useCallback(() => {
    setAuthError(null);
  }, []);

  return {
    authenticated,
    csrfToken,
    isAuthenticating,
    authError,
    login,
    logout,
    clearError,
    getAbortSignal,
  };
}
