export const SESSION_TOKEN_KEY = 'tenantpulse.session';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function session(): StorageLike | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function readSessionToken(): string | null {
  const store = session();
  if (store === null) {
    return null;
  }
  try {
    return store.getItem(SESSION_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function writeSessionToken(token: string): void {
  const store = session();
  if (store === null) {
    return;
  }
  try {
    store.setItem(SESSION_TOKEN_KEY, token);
  } catch {
    // Storage can be unavailable (disabled/private mode); in-memory auth still works.
  }
}

export function clearSessionToken(): void {
  const store = session();
  if (store === null) {
    return;
  }
  try {
    store.removeItem(SESSION_TOKEN_KEY);
  } catch {
    // Ignore storage failures; the in-memory token is still cleared by the caller.
  }
}
