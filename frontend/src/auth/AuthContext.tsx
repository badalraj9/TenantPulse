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

export function AuthProvider({ children, fetchImpl }: AuthProviderProps): ReactElement {
  const tokenRef = useRef<string | null>(null);
  const [claims, setClaims] = useState<JwtClaims | null>(null);

  const logout = useCallback(() => {
    tokenRef.current = null;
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
        setClaims(null);
        throw new Error('Authentication token is expired');
      }
      tokenRef.current = response.token;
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
