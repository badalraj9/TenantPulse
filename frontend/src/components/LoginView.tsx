import {
  AlertCircle,
  ArrowRight,
  Building2,
  Gauge,
  KeyRound,
  Landmark,
  Layers,
  Lock,
  Mail,
  ShieldCheck,
} from 'lucide-react';
import { motion } from 'motion/react';
import { useState, type FormEvent, type ReactElement } from 'react';
import { ApiError } from '../api/client';
import type { LoginRequest } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { AmbientCanvas } from './AmbientCanvas';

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
    <main className="tp-canvas flex min-h-screen items-center justify-center overflow-x-clip px-4 py-12 sm:px-6 lg:px-10">
      <AmbientCanvas />
      <div className="relative z-10 mx-auto grid w-full max-w-5xl items-center gap-10 lg:grid-cols-12 lg:gap-12">
        {/* Open-canvas welcome & informational surface */}
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.36, ease: [0.22, 1, 0.36, 1] }}
          className="space-y-6 lg:col-span-6"
        >
          <div className="flex items-center gap-3">
            <span
              aria-hidden="true"
              className="inline-flex h-10 w-10 items-center justify-center rounded-2xl border border-slate-900/15 bg-slate-950 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_10px_22px_-8px_rgba(15,23,42,0.45)]"
            >
              <Layers className="h-5 w-5" strokeWidth={2} />
            </span>
            <div>
              <p className="text-base font-bold tracking-tight text-slate-950">tenantpulse</p>
              <p className="text-xs font-medium text-slate-600">Operator Control Plane</p>
            </div>
          </div>

          <div className="space-y-3">
            <h1 className="text-balance text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl">
              Multi-tenant metering, rate limits, and ledger control.
            </h1>
            <p className="max-w-lg text-sm leading-relaxed text-slate-600">
              Sign in with your tenant UUID and operator credentials to inspect real-time
              gateway telemetry, audit immutable double-entry journals, and replay dead-lettered
              webhooks.
            </p>
          </div>

          <hr className="tp-hairline max-w-md" />

          <ul className="space-y-3.5 text-xs text-slate-700">
            <li className="flex items-start gap-3">
              <ShieldCheck
                aria-hidden="true"
                className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700"
                strokeWidth={2}
              />
              <div>
                <p className="font-semibold text-slate-900">Row-level tenant isolation</p>
                <p className="mt-0.5 text-slate-600">
                  Every admin session scopes database transactions strictly to your tenant boundary.
                </p>
              </div>
            </li>
            <li className="flex items-start gap-3">
              <Gauge
                aria-hidden="true"
                className="mt-0.5 h-4 w-4 shrink-0 text-slate-700"
                strokeWidth={2}
              />
              <div>
                <p className="font-semibold text-slate-900">Atomic Redis Lua rate limiting</p>
                <p className="mt-0.5 text-slate-600">
                  Monitor token-bucket burst velocity, p50/p95 latency, and monthly quota burn.
                </p>
              </div>
            </li>
            <li className="flex items-start gap-3">
              <Landmark
                aria-hidden="true"
                className="mt-0.5 h-4 w-4 shrink-0 text-slate-700"
                strokeWidth={2}
              />
              <div>
                <p className="font-semibold text-slate-900">Deterministic integer-cent ledger</p>
                <p className="mt-0.5 text-slate-600">
                  Verify balanced debit/credit entries and download reproducible JSON or PDF
                  statements.
                </p>
              </div>
            </li>
          </ul>
        </motion.div>

        {/* Deeply weighted Sign-In island */}
        <motion.section
          initial={{ opacity: 0, y: 16, scale: 0.985 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.38, delay: 0.05, ease: [0.22, 1, 0.36, 1] }}
          aria-label="Operator sign in"
          className="tp-island w-full rounded-2xl p-6 sm:p-8 lg:col-span-6"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span
                aria-hidden="true"
                className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-900/10 bg-slate-100/90 text-slate-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.95)]"
              >
                <Lock className="h-4 w-4" strokeWidth={2} />
              </span>
              <div>
                <h2 className="text-sm font-bold tracking-tight text-slate-950">
                  Operator Sign In
                </h2>
                <p className="text-[11px] font-medium text-slate-500">
                  Authenticate against /admin
                </p>
              </div>
            </div>
            <span className="font-mono text-[11px] font-medium text-slate-500">/admin</span>
          </div>

          <hr className="tp-hairline my-5" />

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="tp-tenant-id"
                className="flex items-center gap-1.5 text-xs font-semibold text-slate-700"
              >
                <Building2 aria-hidden="true" className="h-3.5 w-3.5 text-slate-400" strokeWidth={2} />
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
                className="tp-input w-full rounded-xl px-3.5 py-2.5 font-mono text-xs text-slate-950 placeholder:text-slate-400"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="tp-email"
                className="flex items-center gap-1.5 text-xs font-semibold text-slate-700"
              >
                <Mail aria-hidden="true" className="h-3.5 w-3.5 text-slate-400" strokeWidth={2} />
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
                className="tp-input w-full rounded-xl px-3.5 py-2.5 text-xs text-slate-950 placeholder:text-slate-400"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="tp-password"
                className="flex items-center gap-1.5 text-xs font-semibold text-slate-700"
              >
                <KeyRound aria-hidden="true" className="h-3.5 w-3.5 text-slate-400" strokeWidth={2} />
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
                className="tp-input w-full rounded-xl px-3.5 py-2.5 text-xs text-slate-950 placeholder:text-slate-400"
              />
            </div>

            {errorState !== null && (
              <div
                role="alert"
                className="rounded-xl border border-rose-900/15 bg-rose-50/90 px-3.5 py-3 text-xs text-rose-950"
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle
                    aria-hidden="true"
                    className="mt-0.5 h-4 w-4 shrink-0 text-rose-600"
                    strokeWidth={2}
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[11px] font-semibold text-rose-800">
                        {errorState.code}
                      </span>
                      <span aria-hidden="true" className="text-rose-300">
                        ·
                      </span>
                      <span className="font-medium text-rose-900">{errorState.message}</span>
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
              className="tp-nav-pill inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-slate-950 bg-slate-950 px-4 py-2.5 text-xs font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_6px_16px_-6px_rgba(15,23,42,0.45)] hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span>{submitting ? 'Signing in...' : 'Sign In'}</span>
              <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2.2} />
            </button>
          </form>

          <hr className="tp-hairline my-5" />

          <p className="text-[11px] leading-relaxed text-slate-500">
            Stateless bearer sessions are held strictly in memory for this tab.
          </p>
        </motion.section>
      </div>
    </main>
  );
}
