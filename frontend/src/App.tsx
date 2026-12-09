import { useCallback, useEffect, useState, type ReactElement } from 'react';
import type { NavView } from './api/types';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { ConsoleShell } from './components/ConsoleShell';
import { LoginView } from './components/LoginView';

export interface AppProps {
  fetchImpl?: typeof fetch;
}

function parseNavHash(hash: string): NavView {
  const cleaned = hash.replace(/^#\/?/, '').split('/')[0]?.toLowerCase() ?? '';
  switch (cleaned) {
    case 'overview':
    case 'usage':
    case 'billing':
    case 'webhooks':
    case 'settings':
      return cleaned;
    default:
      return 'overview';
  }
}

function formatNavHash(view: NavView): string {
  return `#/${view}`;
}

function AppRoutes(): ReactElement {
  const { isAuthenticated, claims, logout } = useAuth();
  const [activeView, setActiveView] = useState<NavView>(() =>
    parseNavHash(window.location.hash),
  );

  useEffect(() => {
    const handleHashChange = (): void => {
      setActiveView(parseNavHash(window.location.hash));
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => {
      window.removeEventListener('hashchange', handleHashChange);
    };
  }, []);

  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }
    const targetHash = formatNavHash(activeView);
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
  }, [isAuthenticated, activeView]);

  const handleSelectView = useCallback((view: NavView): void => {
    setActiveView(view);
    const targetHash = formatNavHash(view);
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
  }, []);

  if (!isAuthenticated || claims === null) {
    return <LoginView />;
  }

  return (
    <ConsoleShell
      activeView={activeView}
      onSelectView={handleSelectView}
      claims={claims}
      onLogout={logout}
    />
  );
}

export function App({ fetchImpl }: AppProps): ReactElement {
  return (
    <AuthProvider {...(fetchImpl !== undefined ? { fetchImpl } : {})}>
      <AppRoutes />
    </AuthProvider>
  );
}

export default App;
