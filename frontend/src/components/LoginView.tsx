import { useState, type FormEvent, type ReactElement } from 'react';
import { ApiError } from '../api/client';
import type { LoginRequest } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { GlassOrb } from './GlassOrb';

interface LoginErrorState {
  code: string;
  message: string;
  requestId?: string;
}

export function LoginView(): ReactElement {
  const { login } = useAuth();
  const [tenantId, setTenantId] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorState, setErrorState] = useState<LoginErrorState | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting) {
      return;
    }

    setErrorState(null);
    setSubmitting(true);

    const payload: LoginRequest = {
      tenant_id: tenantId.trim(),
      email: email.trim(),
      password,
    };

    try {
      await login(payload);
    } catch (error) {
      if (error instanceof ApiError) {
        setErrorState({
          code: error.code,
          message: error.message,
          ...(error.requestId !== undefined ? { requestId: error.requestId } : {}),
        });
      } else if (error instanceof Error) {
        setErrorState({
          code: 'AUTH_ERROR',
          message: error.message,
        });
      } else {
        setErrorState({
          code: 'AUTH_ERROR',
          message: 'Unable to sign in',
        });
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="tp-canvas flex min-h-screen flex-col items-center justify-center px-4 py-10">
      <section
        aria-label="Operator sign in"
        className="tp-island w-full max-w-[420px] rounded-2xl p-6 sm:p-7"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <GlassOrb tone="emerald" active size="md" />
            <div>
              <h1 className="text-sm font-semibold tracking-tight text-slate-900">
                tenantpulse
              </h1>
              <p className="text-[11px] font-medium text-slate-500">
                Operator Control Plane
              </p>
            </div>
          </div>
          <span className="rounded-md border border-slate-900/[0.08] bg-slate-100/80 px-2 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wider text-slate-600">
            /admin
          </span>
        </div>

        <hr className="tp-hairline my-5" />

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="tp-tenant-id"
              className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600"
            >
              Tenant ID
            </label>
            <input
              id="tp-tenant-id"
              name="tenant_id"
              type="text"
              autoComplete="organization"
              required
              value={tenantId}
              onChange={(event) => setTenantId(event.target.value)}
              placeholder="00000000-0000-0000-0000-000000000000"
              className="tp-recessed w-full rounded-lg px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900/30 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="tp-email"
              className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600"
            >
              Email
            </label>
            <input
              id="tp-email"
              name="email"
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="operator@tenant.io"
              className="tp-recessed w-full rounded-lg px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900/30 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="tp-password"
              className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600"
            >
              Password
            </label>
            <input
              id="tp-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="tp-recessed w-full rounded-lg px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900/30 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
            />
          </div>

          {errorState !== null && (
            <div
              role="alert"
              className="rounded-xl border border-rose-900/15 bg-rose-50/80 px-3.5 py-2.5 text-xs text-rose-950"
            >
              <div className="flex items-start gap-2.5">
                <GlassOrb tone="rose" active size="sm" className="mt-0.5" />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded border border-rose-900/15 bg-white/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-rose-800">
                      {errorState.code}
                    </span>
                    <span className="font-medium text-rose-900">
                      {errorState.message}
                    </span>
                  </div>
                  {errorState.requestId !== undefined && errorState.requestId.length > 0 && (
                    <p className="font-mono text-[10px] text-rose-700/90">
                      request_id: {errorState.requestId}
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="tp-nav-pill w-full cursor-pointer rounded-xl border border-slate-900 bg-slate-900 px-4 py-2 text-xs font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_2px_4px_rgba(15,23,42,0.18)] hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submitting ? 'Signing in...' : 'Sign In'}
          </button>
        </form>

        <hr className="tp-hairline my-5" />

        <p className="text-[11px] text-slate-500">
          Stateless bearer sessions are held strictly in memory for this tab.
        </p>
      </section>
    </main>
  );
}
