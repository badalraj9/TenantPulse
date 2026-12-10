import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { ApiClient, createApiClient } from '../api/client';
import type { JwtClaims, LoginRequest } from '../api/types';
import { decodeJwtClaims, isTokenExpired } from './jwt';
import { clearSessionToken, readSessionToken, writeSessionToken } from './sessionToken';

export interface AuthContextValue {
  isAuthenticated: boolean;
  claims: JwtClaims | null;
  apiClient: ApiClient;
  login: (payload: LoginRequest) => Promise<void>;
  logout: () => void;
}

export interface AuthProviderProps {
  children: ReactNode;
  fetchImpl?: typeof fetch;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function restoreSession(): { token: string; claims: JwtClaims } | null {
  const token = readSessionToken();
  if (token === null || token.trim().length === 0) {
    return null;
  }
  try {
    const claims = decodeJwtClaims(token);
    if (isTokenExpired(claims)) {
      clearSessionToken();
      return null;
    }
    return { token, claims };
  } catch {
    clearSessionToken();
    return null;
  }
}

export function AuthProvider({ children, fetchImpl }: AuthProviderProps): ReactElement {
  const restored = useMemo(() => restoreSession(), []);
  const tokenRef = useRef<string | null>(restored?.token ?? null);
  const [claims, setClaims] = useState<JwtClaims | null>(restored?.claims ?? null);

  const logout = useCallback(() => {
    tokenRef.current = null;
    clearSessionToken();
    setClaims(null);
  }, []);

  const apiBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim();

  const apiClient = useMemo(
    () =>
      createApiClient({
        getToken: () => tokenRef.current,
        onUnauthorized: logout,
        ...(apiBaseUrl ? { baseUrl: apiBaseUrl } : {}),
        ...(fetchImpl !== undefined ? { fetchImpl } : {}),
      }),
    [apiBaseUrl, fetchImpl, logout],
  );

  const login = useCallback(
    async (payload: LoginRequest): Promise<void> => {
      const response = await apiClient.login(payload);
      const decoded = decodeJwtClaims(response.token);
      if (isTokenExpired(decoded)) {
        tokenRef.current = null;
        clearSessionToken();
        setClaims(null);
        throw new Error('Authentication token is expired');
      }
      tokenRef.current = response.token;
      writeSessionToken(response.token);
      setClaims(decoded);
    },
    [apiClient],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      isAuthenticated: claims !== null,
      claims,
      apiClient,
      login,
      logout,
    }),
    [claims, apiClient, login, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
