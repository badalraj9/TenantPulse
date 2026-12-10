import {
  AlertCircle,
  ChevronDown,
  Gauge,
  KeyRound,
  Lock,
  Terminal,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { ApiError } from '../api/client';
import type {
  ApiKeyRow,
  CreateKeyResponse,
  JwtClaims,
  Member,
  Role,
  TenantLimitsResponse,
  WorkspaceSummary,
} from '../api/types';
import { useAuth } from '../auth/AuthContext';
import {
  canChangeRoles,
  canManageLimits,
  canViewSecrets,
  isViewer,
  RbacGate,
} from '../auth/rbac';
import { formatInteger, toBigIntStrict } from '../lib/format';

type SettingsTab = 'secrets' | 'limits' | 'team';

interface UiErrorState {
  code: string;
  message: string;
  requestId?: string;
}

function toErrorState(reason: unknown, fallbackCode: string): UiErrorState {
  if (reason instanceof ApiError) {
    return {
      code: reason.code,
      message: reason.message,
      ...(reason.requestId !== undefined ? { requestId: reason.requestId } : {}),
    };
  }
  if (reason instanceof Error) {
    return { code: fallbackCode, message: reason.message };
  }
  return { code: fallbackCode, message: 'Request failed' };
}

function InlineErrorBanner({ error }: { error: UiErrorState }): ReactElement {
  return (
    <div role="alert" className="tp-recessed rounded-xl px-4 py-3 text-xs text-rose-950">
      <div className="flex items-start gap-2.5">
        <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[11px] font-semibold text-rose-800">{error.code}</span>
            <span aria-hidden="true" className="text-rose-300">
              ·
            </span>
            <span className="font-medium text-rose-900">{error.message}</span>
          </div>
          {error.requestId !== undefined && error.requestId.length > 0 && (
            <p className="font-mono text-[10px] text-rose-700/90">
              request_id: {error.requestId}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function ScopeDrawer({
  viewKey,
  summary,
  endpoints,
}: {
  viewKey: string;
  summary: string;
  endpoints: readonly string[];
}): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const panelId = `tp-settings-scope-${viewKey}`;

  return (
    <div className="mt-4">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded((previous) => !previous)}
        className="tp-nav-pill inline-flex cursor-pointer items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold text-slate-700"
      >
        <Terminal aria-hidden="true" className="h-3.5 w-3.5 text-slate-500" />
        <span>{expanded ? 'Hide Data Scope' : 'Inspect Data Scope'}</span>
        <ChevronDown
          aria-hidden="true"
          className={`h-3.5 w-3.5 text-slate-400 transition-transform duration-200 ${
            expanded ? 'rotate-180' : ''
          }`}
        />
      </button>
      {expanded && (
        <div id={panelId} className="tp-drawer tp-recessed mt-3 rounded-xl p-4 text-xs text-slate-700">
          <p>{summary}</p>
          <hr className="tp-hairline my-3" />
          <p className="text-[11px] font-semibold text-slate-600">
            Authoritative Control-Plane Endpoints
          </p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {endpoints.map((endpoint) => (
              <li
                key={endpoint}
                className="rounded-lg border border-slate-900/[0.09] px-2.5 py-1 font-mono text-[11px] text-slate-800"
              >
                {endpoint}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function parsePositiveInteger(raw: string): bigint | null {
  try {
    const value = toBigIntStrict(raw.trim());
    if (value <= 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
      return null;
    }
    return value;
  } catch {
    return null;
  }
}

export interface SettingsViewProps {
  claims: JwtClaims;
}

export function SettingsView({ claims }: SettingsViewProps): ReactElement {
  const { apiClient } = useAuth();
  const viewerOnly = isViewer(claims.role);

  const [activeTab, setActiveTab] = useState<SettingsTab>(() =>
    viewerOnly ? 'team' : 'secrets',
  );

  const [workspace, setWorkspace] = useState<WorkspaceSummary | null>(null);
  const [members, setMembers] = useState<Member[] | null>(null);
  const [workspaceError, setWorkspaceError] = useState<UiErrorState | null>(null);
  const [membersError, setMembersError] = useState<UiErrorState | null>(null);

  const [apiKeys, setApiKeys] = useState<ApiKeyRow[] | null>(null);
  const [limits, setLimits] = useState<TenantLimitsResponse | null>(null);
  const [keysError, setKeysError] = useState<UiErrorState | null>(null);
  const [limitsError, setLimitsError] = useState<UiErrorState | null>(null);

  const [newKeyName, setNewKeyName] = useState('');
  const [oneTimeSecret, setOneTimeSecret] = useState<CreateKeyResponse | null>(null);
  const [creatingKey, setCreatingKey] = useState(false);

  const [burstInput, setBurstInput] = useState('');
  const [refillInput, setRefillInput] = useState('');
  const [quotaInput, setQuotaInput] = useState('');
  const [savingLimits, setSavingLimits] = useState(false);

  const [roleError, setRoleError] = useState<UiErrorState | null>(null);

  const canViewOperatorSettings =
    canViewSecrets(claims.role) && canManageLimits(claims.role);

  useEffect(() => {
    if (viewerOnly && activeTab !== 'team') {
      setActiveTab('team');
    }
  }, [viewerOnly, activeTab]);

  // Workspace and members are readable by all three roles.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [workspaceResult, membersResult] = await Promise.allSettled([
        apiClient.getWorkspace(),
        apiClient.getMembers(),
      ]);
      if (cancelled) {
        return;
      }
      if (workspaceResult.status === 'fulfilled') {
        setWorkspace(workspaceResult.value);
      } else {
        setWorkspaceError(toErrorState(workspaceResult.reason, 'WORKSPACE_ERROR'));
      }
      if (membersResult.status === 'fulfilled') {
        setMembers(membersResult.value);
      } else {
        setMembersError(toErrorState(membersResult.reason, 'MEMBERS_ERROR'));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apiClient]);

  // Guard the request itself: VIEWER must never hit keys or limits endpoints.
  useEffect(() => {
    if (!canViewOperatorSettings) {
      return;
    }
    let cancelled = false;
    void (async () => {
      const [keysResult, limitsResult] = await Promise.allSettled([
        apiClient.getApiKeys(),
        apiClient.getLimits(),
      ]);
      if (cancelled) {
        return;
      }
      if (keysResult.status === 'fulfilled') {
        setApiKeys(keysResult.value);
      } else {
        setKeysError(toErrorState(keysResult.reason, 'API_KEYS_ERROR'));
      }
      if (limitsResult.status === 'fulfilled') {
        setLimits(limitsResult.value);
        setBurstInput(String(limitsResult.value.burstCapacity));
        setRefillInput(String(limitsResult.value.refillPerSec));
        setQuotaInput(String(limitsResult.value.monthlyQuota));
      } else {
        setLimitsError(toErrorState(limitsResult.reason, 'LIMITS_ERROR'));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apiClient, canViewOperatorSettings]);

  function closeOneTimeSecret(): void {
    setOneTimeSecret(null);
    setNewKeyName('');
  }

  async function handleCreateKey(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (creatingKey) {
      return;
    }
    setKeysError(null);
    setCreatingKey(true);
    try {
      const created = await apiClient.createApiKey(newKeyName.trim());
      setOneTimeSecret(created);
      const refreshed = await apiClient.getApiKeys();
      setApiKeys(refreshed);
    } catch (error) {
      setKeysError(toErrorState(error, 'KEY_CREATE_ERROR'));
    } finally {
      setCreatingKey(false);
    }
  }

  async function handleRevokeKey(id: string): Promise<void> {
    setKeysError(null);
    try {
      await apiClient.revokeApiKey(id);
      setApiKeys((previous) =>
        previous === null
          ? previous
          : previous.map((row) =>
              row.id === id ? { ...row, revoked_at: new Date().toISOString() } : row,
            ),
      );
    } catch (error) {
      setKeysError(toErrorState(error, 'KEY_REVOKE_ERROR'));
    }
  }

  async function handleSaveLimits(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (savingLimits) {
      return;
    }
    setLimitsError(null);

    const burst = parsePositiveInteger(burstInput);
    const refill = parsePositiveInteger(refillInput);
    const quota = parsePositiveInteger(quotaInput);
    if (burst === null || refill === null || quota === null) {
      setLimitsError({
        code: 'INVALID_LIMITS',
        message: 'burstCapacity, refillPerSec and monthlyQuota must be positive integers',
      });
      return;
    }

    const payload: TenantLimitsResponse = {
      burstCapacity: Number(burst),
      refillPerSec: Number(refill),
      monthlyQuota: Number(quota),
    };
    setSavingLimits(true);
    try {
      const saved = await apiClient.putLimits(payload);
      setLimits(saved);
      setBurstInput(String(saved.burstCapacity));
      setRefillInput(String(saved.refillPerSec));
      setQuotaInput(String(saved.monthlyQuota));
    } catch (error) {
      setLimitsError(toErrorState(error, 'LIMITS_SAVE_ERROR'));
    } finally {
      setSavingLimits(false);
    }
  }

  async function handleRoleChange(member: Member, role: Role): Promise<void> {
    if (!canChangeRoles(claims.role) || member.role === role) {
      return;
    }
    setRoleError(null);
    try {
      const updated = await apiClient.updateMemberRole(member.id, { role });
      setMembers((previous) =>
        previous === null
          ? previous
          : previous.map((row) => (row.id === updated.id ? updated : row)),
      );
    } catch (error) {
      setRoleError(toErrorState(error, 'ROLE_UPDATE_ERROR'));
    }
  }

  return (
    <section aria-label="Settings and Secrets" className="tp-island rounded-2xl p-6 sm:p-7">
      <div
        role="tablist"
        aria-label="Settings sections"
        className="tp-droplet-track inline-flex flex-wrap items-center gap-1 rounded-xl p-1"
      >
        <RbacGate role={claims.role} allow={['OWNER', 'ADMIN']}>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'secrets'}
            onClick={() => setActiveTab('secrets')}
            className="tp-nav-pill inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold text-slate-950"
          >
            <KeyRound aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Secrets &amp; API Keys</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'limits'}
            onClick={() => setActiveTab('limits')}
            className="tp-nav-pill inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold text-slate-950"
          >
            <Gauge aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Rate Limits &amp; Quotas</span>
          </button>
        </RbacGate>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'team'}
          onClick={() => setActiveTab('team')}
          className="tp-nav-pill inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold text-slate-950"
        >
          <Users aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Workspace &amp; Team</span>
        </button>
      </div>

      <hr className="tp-hairline my-5" />

      <RbacGate role={claims.role} allow={['OWNER', 'ADMIN']}>
        {activeTab === 'secrets' && (
          <div role="tabpanel" aria-label="Secrets and API Keys" className="space-y-4">
            <form
              role="form"
              aria-label="Create API key"
              onSubmit={(event) => void handleCreateKey(event)}
              className="tp-recessed flex flex-wrap items-end gap-3 rounded-xl p-5"
            >
              <div className="min-w-0 flex-1">
                <label htmlFor="settings-new-key-name" className="block text-xs font-semibold text-slate-700">
                  Key name
                </label>
                <input
                  id="settings-new-key-name"
                  value={newKeyName}
                  onChange={(event) => setNewKeyName(event.target.value)}
                  placeholder="production-api"
                  required
                  className="tp-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-xs text-slate-950"
                />
              </div>
              <button
                type="submit"
                disabled={creatingKey || newKeyName.trim().length === 0}
                className="tp-nav-pill inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-semibold text-slate-950 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <KeyRound aria-hidden="true" className="h-3.5 w-3.5" />
                <span>{creatingKey ? 'Creating…' : 'Create key'}</span>
              </button>
            </form>

            {keysError !== null && <InlineErrorBanner error={keysError} />}

            <div className="tp-recessed overflow-hidden rounded-xl">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="text-[11px] uppercase tracking-wide text-slate-500">
                    <th className="px-4 py-3 font-semibold">Name</th>
                    <th className="px-4 py-3 font-semibold">Prefix</th>
                    <th className="px-4 py-3 font-semibold">Created</th>
                    <th className="px-4 py-3 font-semibold">Status</th>
                    <th className="px-4 py-3 font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(apiKeys ?? []).map((row) => (
                    <tr key={row.id} className="border-t border-slate-900/[0.06]">
                      <td className="px-4 py-3 font-medium text-slate-900">{row.name}</td>
                      <td className="px-4 py-3 font-mono text-[11px] text-slate-800">{row.key_prefix}</td>
                      <td className="px-4 py-3 font-mono text-[11px] text-slate-600">{row.created_at}</td>
                      <td className="px-4 py-3 text-slate-700">
                        {row.revoked_at === null ? 'Active' : 'Revoked'}
                      </td>
                      <td className="px-4 py-3">
                        {row.revoked_at === null ? (
                          <button
                            type="button"
                            onClick={() => void handleRevokeKey(row.id)}
                            className="tp-nav-pill cursor-pointer rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-slate-800"
                          >
                            Revoke
                          </button>
                        ) : (
                          <span className="text-[11px] text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {apiKeys !== null && apiKeys.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-5 text-center text-xs text-slate-500">
                        No API keys issued yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <p className="text-[11px] text-slate-500">
              Full secrets are displayed exactly once at creation and are never persisted in the UI.
            </p>
            <ScopeDrawer
              viewKey="secrets"
              summary="Manages data-plane credentials via prefix-indexed lookups and salted SHA-256 verification on the backend."
              endpoints={[
                'GET /admin/settings/api-keys',
                'POST /admin/settings/api-keys',
                'DELETE /admin/settings/api-keys',
              ]}
            />
          </div>
        )}

        {activeTab === 'limits' && (
          <div role="tabpanel" aria-label="Rate Limits and Quotas" className="space-y-4">
            <h2 className="text-sm font-semibold text-slate-950">
              Burst &amp; Monthly Quota Ceilings (OWNER / ADMIN)
            </h2>
            <form
              role="form"
              aria-label="Update rate limits"
              onSubmit={(event) => void handleSaveLimits(event)}
              className="tp-recessed rounded-xl p-5"
            >
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label htmlFor="settings-burst" className="block text-xs font-semibold text-slate-700">
                    Burst capacity
                  </label>
                  <input
                    id="settings-burst"
                    inputMode="numeric"
                    value={burstInput}
                    onChange={(event) => setBurstInput(event.target.value)}
                    className="tp-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 font-mono text-xs text-slate-950"
                  />
                </div>
                <div>
                  <label htmlFor="settings-refill" className="block text-xs font-semibold text-slate-700">
                    Refill per second
                  </label>
                  <input
                    id="settings-refill"
                    inputMode="numeric"
                    value={refillInput}
                    onChange={(event) => setRefillInput(event.target.value)}
                    className="tp-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 font-mono text-xs text-slate-950"
                  />
                </div>
                <div>
                  <label htmlFor="settings-quota" className="block text-xs font-semibold text-slate-700">
                    Monthly quota
                  </label>
                  <input
                    id="settings-quota"
                    inputMode="numeric"
                    value={quotaInput}
                    onChange={(event) => setQuotaInput(event.target.value)}
                    className="tp-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 font-mono text-xs text-slate-950"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={savingLimits}
                className="tp-nav-pill mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-semibold text-slate-950 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Gauge aria-hidden="true" className="h-3.5 w-3.5" />
                <span>{savingLimits ? 'Saving…' : 'Save limits'}</span>
              </button>
            </form>

            {limitsError !== null && <InlineErrorBanner error={limitsError} />}

            {limits !== null && (
              <dl className="grid gap-3 sm:grid-cols-3">
                <div className="tp-recessed rounded-xl p-4">
                  <dt className="text-[11px] font-medium text-slate-500">Current burst</dt>
                  <dd className="mt-1 font-mono text-sm font-semibold text-slate-950">
                    {formatInteger(limits.burstCapacity)}
                  </dd>
                </div>
                <div className="tp-recessed rounded-xl p-4">
                  <dt className="text-[11px] font-medium text-slate-500">Current refill / sec</dt>
                  <dd className="mt-1 font-mono text-sm font-semibold text-slate-950">
                    {formatInteger(limits.refillPerSec)}
                  </dd>
                </div>
                <div className="tp-recessed rounded-xl p-4">
                  <dt className="text-[11px] font-medium text-slate-500">Current monthly quota</dt>
                  <dd className="mt-1 font-mono text-sm font-semibold text-slate-950">
                    {formatInteger(limits.monthlyQuota)}
                  </dd>
                </div>
              </dl>
            )}
          </div>
        )}
      </RbacGate>

      {activeTab === 'team' && (
        <div role="tabpanel" aria-label="Workspace and Team" className="space-y-4">
          <h2 className="text-sm font-semibold text-slate-950">Workspace &amp; Team Context</h2>
          {(workspaceError !== null || membersError !== null || roleError !== null) && (
            <div className="space-y-2">
              {workspaceError !== null && <InlineErrorBanner error={workspaceError} />}
              {membersError !== null && <InlineErrorBanner error={membersError} />}
              {roleError !== null && <InlineErrorBanner error={roleError} />}
            </div>
          )}

          <div className="tp-recessed rounded-xl p-5">
            <dl className="grid gap-3 sm:grid-cols-4">
              <div>
                <dt className="text-[11px] font-medium text-slate-500">Workspace</dt>
                <dd className="mt-1 text-sm font-semibold text-slate-950">
                  {workspace?.name ?? '—'}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-medium text-slate-500">Currency</dt>
                <dd className="mt-1 font-mono text-sm font-semibold text-slate-950">
                  {workspace?.currency_code ?? '—'}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-medium text-slate-500">Plan</dt>
                <dd className="mt-1 font-mono text-sm font-semibold text-slate-950">
                  {workspace?.plan_type ?? '—'}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-medium text-slate-500">Tenant</dt>
                <dd className="mt-1 font-mono text-sm font-semibold text-slate-950">
                  {claims.tenant_id.slice(0, 8)}
                </dd>
              </div>
            </dl>
          </div>

          <div className="tp-recessed overflow-hidden rounded-xl">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[11px] uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-3 font-semibold">Member</th>
                  <th className="px-4 py-3 font-semibold">Role</th>
                </tr>
              </thead>
              <tbody>
                {(members ?? []).map((member) => (
                  <tr key={member.id} className="border-t border-slate-900/[0.06]">
                    <td className="px-4 py-3 font-medium text-slate-900">{member.email}</td>
                    <td className="px-4 py-3">
                      {canChangeRoles(claims.role) ? (
                        <select
                          aria-label={`Role for ${member.email}`}
                          value={member.role}
                          onChange={(event) =>
                            void handleRoleChange(member, event.target.value as Role)
                          }
                          className="tp-input rounded-lg px-2.5 py-1.5 text-xs text-slate-950"
                        >
                          <option value="OWNER">OWNER</option>
                          <option value="ADMIN">ADMIN</option>
                          <option value="VIEWER">VIEWER</option>
                        </select>
                      ) : (
                        <span className="font-mono text-[11px] text-slate-700">{member.role}</span>
                      )}
                    </td>
                  </tr>
                ))}
                {members !== null && members.length === 0 && (
                  <tr>
                    <td colSpan={2} className="px-4 py-5 text-center text-xs text-slate-500">
                      No members visible for this tenant.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {viewerOnly && (
            <p className="flex items-center gap-2 text-[11px] text-slate-600">
              <Lock aria-hidden="true" className="h-3.5 w-3.5" />
              Read-only VIEWER session: secrets, limits and role changes are restricted to
              OWNER and ADMIN roles.
            </p>
          )}
        </div>
      )}

      {oneTimeSecret !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="One-time API key secret"
          className="tp-island fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"
        >
          <div className="w-full max-w-lg rounded-2xl border border-slate-900/10 bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-slate-950">Copy this API key now</h2>
                <p className="mt-1 text-xs text-slate-600">
                  The plaintext secret is shown once and will never be displayed again.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close one-time secret"
                onClick={closeOneTimeSecret}
                className="tp-nav-pill cursor-pointer rounded-lg p-2 text-slate-700"
              >
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            </div>
            <code
              data-testid="one-time-secret"
              className="mt-4 block break-all rounded-xl border border-slate-900/10 bg-slate-50 p-4 font-mono text-xs text-slate-950"
            >
              {oneTimeSecret.key}
            </code>
            <button
              type="button"
              onClick={closeOneTimeSecret}
              className="tp-nav-pill mt-4 cursor-pointer rounded-xl px-3.5 py-2.5 text-xs font-semibold text-slate-950"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
