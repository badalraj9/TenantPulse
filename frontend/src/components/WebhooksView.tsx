import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';
import { ApiError } from '../api/client';
import type {
  DlqEntry,
  DlqReplayResponse,
  JwtClaims,
  WebhookEndpoint,
  WebhookEndpointRequest,
} from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { RbacGate } from '../auth/rbac';
import { formatInteger, formatPrettyJson } from '../lib/format';
import { GlassOrb } from './GlassOrb';

export interface WebhooksViewProps {
  claims: JwtClaims;
}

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
    return {
      code: fallbackCode,
      message: reason.message,
    };
  }
  return {
    code: fallbackCode,
    message: 'Request failed',
  };
}

function serializePrettyJson(value: unknown): string {
  if (value === undefined) {
    return '--';
  }
  return formatPrettyJson(JSON.stringify(value));
}

function serializeEditableJson(value: unknown): string {
  if (value === undefined) {
    return '{}';
  }
  return formatPrettyJson(JSON.stringify(value));
}

interface InlineErrorBannerProps {
  error: UiErrorState;
}

function InlineErrorBanner({ error }: InlineErrorBannerProps): ReactElement {
  return (
    <div
      role="alert"
      className="rounded-xl border border-rose-900/15 bg-rose-50/85 px-3.5 py-2.5 text-xs text-rose-950"
    >
      <div className="flex items-start gap-2.5">
        <GlassOrb tone="rose" active size="sm" className="mt-0.5" />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded border border-rose-900/15 bg-white/85 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-rose-800">
              {error.code}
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

export function WebhooksView({ claims }: WebhooksViewProps): ReactElement {
  const { apiClient } = useAuth();
  const requestSeqRef = useRef(0);

  const [loading, setLoading] = useState(true);
  const [endpoints, setEndpoints] = useState<WebhookEndpoint[] | null>(null);
  const [dlqEntries, setDlqEntries] = useState<DlqEntry[] | null>(null);

  const [endpointsError, setEndpointsError] = useState<UiErrorState | null>(null);
  const [dlqError, setDlqError] = useState<UiErrorState | null>(null);

  const [registerOpen, setRegisterOpen] = useState(false);
  const [createUrl, setCreateUrl] = useState('');
  const [createSecret, setCreateSecret] = useState('');
  const [createActive, setCreateActive] = useState(true);
  const [creatingEndpoint, setCreatingEndpoint] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editUrl, setEditUrl] = useState('');
  const [editSecret, setEditSecret] = useState('');
  const [editActive, setEditActive] = useState(true);
  const [savingEdit, setSavingEdit] = useState(false);
  const [deletingEndpointId, setDeletingEndpointId] = useState<string | null>(null);

  const [endpointActionError, setEndpointActionError] = useState<UiErrorState | null>(null);
  const [endpointNotice, setEndpointNotice] = useState<string | null>(null);

  const [expandedDlqIds, setExpandedDlqIds] = useState<Record<string, boolean>>({});
  const [dlqDrafts, setDlqDrafts] = useState<Record<string, string>>({});
  const [dlqActionErrors, setDlqActionErrors] = useState<Record<string, UiErrorState | undefined>>(
    {},
  );
  const [dlqActionNotices, setDlqActionNotices] = useState<Record<string, string | undefined>>({});
  const [savingDlqId, setSavingDlqId] = useState<string | null>(null);
  const [replayingDlqId, setReplayingDlqId] = useState<string | null>(null);
  const [replaySuccess, setReplaySuccess] = useState<DlqReplayResponse | null>(null);

  const loadAll = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);

    const [endpointsRes, dlqRes] = await Promise.allSettled([
      apiClient.getWebhookEndpoints(),
      apiClient.getWebhookDlq(),
    ]);

    if (seq !== requestSeqRef.current) {
      return;
    }

    if (endpointsRes.status === 'fulfilled') {
      setEndpoints(endpointsRes.value.endpoints);
      setEndpointsError(null);
    } else {
      setEndpointsError(toErrorState(endpointsRes.reason, 'WEBHOOK_ENDPOINTS_ERROR'));
    }

    if (dlqRes.status === 'fulfilled') {
      setDlqEntries(dlqRes.value.entries);
      setDlqError(null);
    } else {
      setDlqError(toErrorState(dlqRes.reason, 'WEBHOOK_DLQ_ERROR'));
    }

    setLoading(false);
  }, [apiClient]);

  useEffect(() => {
    void loadAll();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [loadAll]);

  async function handleCreateEndpoint(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (creatingEndpoint) {
      return;
    }

    const trimmedUrl = createUrl.trim();
    const trimmedSecret = createSecret.trim();
    if (!trimmedUrl || !trimmedSecret) {
      setEndpointActionError({
        code: 'INVALID_WEBHOOK_ENDPOINT',
        message: 'A valid http/https url and a non-blank signing_secret are required',
      });
      return;
    }

    setCreatingEndpoint(true);
    setEndpointActionError(null);
    setEndpointNotice(null);

    try {
      const created = await apiClient.createWebhookEndpoint({
        url: trimmedUrl,
        signing_secret: trimmedSecret,
        active: createActive,
      });
      setEndpoints((prev) => (prev === null ? [created] : [created, ...prev]));
      setCreateUrl('');
      setCreateSecret('');
      setCreateActive(true);
      setRegisterOpen(false);
      setEndpointNotice(`Endpoint registered (${created.url})`);
    } catch (err) {
      setEndpointActionError(toErrorState(err, 'WEBHOOK_CREATE_ERROR'));
    } finally {
      setCreatingEndpoint(false);
    }
  }

  function startEditEndpoint(endpoint: WebhookEndpoint): void {
    setEndpointActionError(null);
    setEndpointNotice(null);
    if (editingId === endpoint.id) {
      setEditingId(null);
      return;
    }
    setEditingId(endpoint.id);
    setEditUrl(endpoint.url);
    setEditSecret('');
    setEditActive(endpoint.active);
  }

  async function handleSaveEndpointEdit(
    event: FormEvent<HTMLFormElement>,
    endpointId: string,
  ): Promise<void> {
    event.preventDefault();
    if (savingEdit) {
      return;
    }

    const trimmedUrl = editUrl.trim();
    if (!trimmedUrl) {
      setEndpointActionError({
        code: 'INVALID_WEBHOOK_ENDPOINT',
        message: 'A valid http/https url is required',
      });
      return;
    }

    const trimmedSecret = editSecret.trim();
    const payload: WebhookEndpointRequest = {
      url: trimmedUrl,
      active: editActive,
      ...(trimmedSecret.length > 0 ? { signing_secret: trimmedSecret } : {}),
    };

    setSavingEdit(true);
    setEndpointActionError(null);
    setEndpointNotice(null);

    try {
      const updated = await apiClient.updateWebhookEndpoint(endpointId, payload);
      setEndpoints((prev) =>
        prev === null ? [updated] : prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      setEditingId(null);
      setEditSecret('');
      setEndpointNotice(`Endpoint updated (${updated.url})`);
    } catch (err) {
      setEndpointActionError(toErrorState(err, 'WEBHOOK_UPDATE_ERROR'));
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleDeleteEndpoint(endpoint: WebhookEndpoint): Promise<void> {
    if (deletingEndpointId !== null) {
      return;
    }

    setDeletingEndpointId(endpoint.id);
    setEndpointActionError(null);
    setEndpointNotice(null);

    try {
      await apiClient.deleteWebhookEndpoint(endpoint.id);
      setEndpoints((prev) =>
        prev === null ? null : prev.filter((item) => item.id !== endpoint.id),
      );
      if (editingId === endpoint.id) {
        setEditingId(null);
      }
      setEndpointNotice(`Endpoint deleted (${endpoint.url})`);
    } catch (err) {
      setEndpointActionError(toErrorState(err, 'WEBHOOK_DELETE_ERROR'));
    } finally {
      setDeletingEndpointId(null);
    }
  }

  function toggleDlqInspect(entry: DlqEntry): void {
    const nextExpanded = !expandedDlqIds[entry.id];
    setExpandedDlqIds((prev) => ({
      ...prev,
      [entry.id]: nextExpanded,
    }));
    if (nextExpanded && dlqDrafts[entry.id] === undefined) {
      setDlqDrafts((prev) => ({
        ...prev,
        [entry.id]: serializeEditableJson(entry.payloadJson),
      }));
    }
  }

  async function handleSaveDlqPayload(entry: DlqEntry): Promise<void> {
    if (savingDlqId !== null || replayingDlqId !== null) {
      return;
    }

    const rawDraft = dlqDrafts[entry.id] ?? serializeEditableJson(entry.payloadJson);
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawDraft);
    } catch {
      setDlqActionErrors((prev) => ({
        ...prev,
        [entry.id]: {
          code: 'INVALID_JSON_PAYLOAD',
          message: 'Payload must be valid JSON before saving.',
        },
      }));
      return;
    }

    setSavingDlqId(entry.id);
    setDlqActionErrors((prev) => ({ ...prev, [entry.id]: undefined }));
    setDlqActionNotices((prev) => ({ ...prev, [entry.id]: undefined }));

    try {
      const updated = await apiClient.editDlqPayload(entry.id, parsed);
      setDlqEntries((prev) =>
        prev === null ? [updated] : prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      setDlqDrafts((prev) => ({
        ...prev,
        [updated.id]: serializeEditableJson(updated.payloadJson),
      }));
      setDlqActionNotices((prev) => ({
        ...prev,
        [updated.id]: 'DLQ payload saved',
      }));
    } catch (err) {
      setDlqActionErrors((prev) => ({
        ...prev,
        [entry.id]: toErrorState(err, 'DLQ_EDIT_ERROR'),
      }));
    } finally {
      setSavingDlqId(null);
    }
  }

  async function handleReplayDlqEntry(entry: DlqEntry): Promise<void> {
    if (savingDlqId !== null || replayingDlqId !== null) {
      return;
    }

    setReplayingDlqId(entry.id);
    setDlqActionErrors((prev) => ({ ...prev, [entry.id]: undefined }));
    setDlqActionNotices((prev) => ({ ...prev, [entry.id]: undefined }));
    setReplaySuccess(null);

    try {
      const result = await apiClient.replayDlqEntry(entry.id);
      setReplaySuccess(result);
      try {
        const refreshed = await apiClient.getWebhookDlq();
        setDlqEntries(refreshed.entries);
        setDlqError(null);
      } catch (refreshErr) {
        setDlqEntries((prev) =>
          prev === null
            ? null
            : prev.map((item) =>
                item.id === entry.id ? { ...item, status: 'REPLAYED' } : item,
              ),
        );
        setDlqError(toErrorState(refreshErr, 'DLQ_REFRESH_ERROR'));
      }
    } catch (err) {
      setDlqActionErrors((prev) => ({
        ...prev,
        [entry.id]: toErrorState(err, 'DLQ_REPLAY_ERROR'),
      }));
    } finally {
      setReplayingDlqId(null);
    }
  }

  const activeEndpointCount =
    endpoints !== null ? endpoints.filter((endpoint) => endpoint.active).length : null;
  const pendingDlqCount =
    dlqEntries !== null
      ? dlqEntries.filter((entry) => entry.status === 'PENDING').length
      : null;

  return (
    <div className="space-y-5">
      <section aria-label="Webhooks & DLQ" className="tp-island rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <GlassOrb
              tone={pendingDlqCount !== null && pendingDlqCount > 0 ? 'amber' : 'emerald'}
              active
              size="md"
              className="mt-1"
            />
            <div>
              <h1 className="text-base font-semibold tracking-tight text-slate-900">
                Webhooks &amp; DLQ
              </h1>
              <p className="mt-0.5 text-xs text-slate-600">
                HMAC-signed delivery endpoints, dead-letter inspection, and outbox replay controls.
              </p>

              <div className="mt-2.5 flex flex-wrap items-center gap-3 text-[11px] font-medium text-slate-700">
                <span className="tabular-nums inline-flex items-center gap-1.5">
                  <GlassOrb
                    tone={activeEndpointCount !== null && activeEndpointCount > 0 ? 'emerald' : 'slate'}
                    active={activeEndpointCount !== null}
                    size="sm"
                  />
                  <span>
                    {endpoints === null || activeEndpointCount === null
                      ? 'Endpoints pending'
                      : `${formatInteger(activeEndpointCount)} active / ${formatInteger(endpoints.length)} endpoints`}
                  </span>
                </span>

                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>

                <span className="tabular-nums inline-flex items-center gap-1.5">
                  <GlassOrb
                    tone={
                      pendingDlqCount === null
                        ? 'slate'
                        : pendingDlqCount > 0
                          ? 'amber'
                          : 'emerald'
                    }
                    active={pendingDlqCount !== null}
                    size="sm"
                  />
                  <span>
                    {pendingDlqCount === null
                      ? 'DLQ pending'
                      : `${formatInteger(pendingDlqCount)} pending DLQ`}
                  </span>
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <RbacGate role={claims.role} allow={['OWNER', 'ADMIN']}>
              <button
                type="button"
                aria-expanded={registerOpen}
                onClick={() => {
                  setRegisterOpen((prev) => !prev);
                  setEndpointActionError(null);
                }}
                className="tp-nav-pill cursor-pointer rounded-xl border border-slate-900 bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_2px_4px_rgba(15,23,42,0.16)] hover:bg-slate-800"
              >
                {registerOpen ? 'Close Register Form' : 'Register Endpoint'}
              </button>
            </RbacGate>

            <button
              type="button"
              disabled={loading}
              onClick={() => void loadAll()}
              className="tp-nav-pill cursor-pointer rounded-xl border border-slate-900/10 bg-[#FAFBFD] px-3.5 py-1.5 text-xs font-semibold text-slate-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_1px_2px_rgba(15,23,42,0.06)] hover:border-slate-900/20 hover:text-slate-950 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loading ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>
        </div>

        <RbacGate role={claims.role} allow={['OWNER', 'ADMIN']}>
          {registerOpen && (
            <form
              onSubmit={(event) => void handleCreateEndpoint(event)}
              className="tp-drawer tp-recessed mt-4 space-y-3 rounded-xl p-4"
              aria-label="Register webhook endpoint"
            >
              <div className="grid gap-3 md:grid-cols-12 md:items-end">
                <div className="space-y-1 md:col-span-5">
                  <label
                    htmlFor="tp-webhook-create-url"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Endpoint URL
                  </label>
                  <input
                    id="tp-webhook-create-url"
                    name="url"
                    type="text"
                    value={createUrl}
                    onChange={(event) => setCreateUrl(event.target.value)}
                    placeholder="https://hooks.example.com/tenantpulse"
                    className="tp-recessed w-full rounded-lg bg-[#FAFBFD] px-3 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900/30 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                  />
                </div>

                <div className="space-y-1 md:col-span-5">
                  <label
                    htmlFor="tp-webhook-create-secret"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Signing secret
                  </label>
                  <input
                    id="tp-webhook-create-secret"
                    name="signing_secret"
                    type="password"
                    autoComplete="new-password"
                    value={createSecret}
                    onChange={(event) => setCreateSecret(event.target.value)}
                    placeholder="whsec_..."
                    className="tp-recessed w-full rounded-lg bg-[#FAFBFD] px-3 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900/30 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                  />
                </div>

                <div className="flex items-center gap-2 pb-1.5 md:col-span-2">
                  <input
                    id="tp-webhook-create-active"
                    name="active"
                    type="checkbox"
                    checked={createActive}
                    onChange={(event) => setCreateActive(event.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900"
                  />
                  <label
                    htmlFor="tp-webhook-create-active"
                    className="text-xs font-medium text-slate-700"
                  >
                    Active
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRegisterOpen(false)}
                  className="tp-nav-pill cursor-pointer rounded-lg border border-slate-900/10 bg-[#FAFBFD] px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-slate-900/20 hover:text-slate-950"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingEndpoint}
                  className="tp-nav-pill cursor-pointer rounded-lg border border-slate-900 bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {creatingEndpoint ? 'Saving...' : 'Save Endpoint'}
                </button>
              </div>
            </form>
          )}
        </RbacGate>

        {endpointNotice !== null && (
          <div
            role="status"
            className="mt-4 flex items-center gap-2.5 rounded-xl border border-emerald-900/15 bg-emerald-50/80 px-4 py-2.5 text-xs font-medium text-emerald-950"
          >
            <GlassOrb tone="emerald" active size="sm" />
            <span>{endpointNotice}</span>
          </div>
        )}

        {endpointActionError !== null && (
          <div className="mt-4">
            <InlineErrorBanner error={endpointActionError} />
          </div>
        )}
      </section>

      <section aria-label="Registered Endpoints" className="tp-island rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
            Registered Endpoints
          </h2>
          <span className="font-mono text-[10px] text-slate-500">
            GET /admin/webhooks/endpoints
          </span>
        </div>

        <hr className="tp-hairline my-4" />

        {endpointsError !== null && (
          <div className="mb-4">
            <InlineErrorBanner error={endpointsError} />
          </div>
        )}

        {endpoints === null ? (
          endpointsError === null && (
            <p className="text-xs text-slate-500">Loading webhook endpoints...</p>
          )
        ) : endpoints.length === 0 ? (
          <p className="text-xs text-slate-500">No webhook endpoints registered yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-900/[0.08] text-[11px] font-semibold text-slate-500">
                  <th className="py-2 pr-4">Endpoint URL</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 pr-4">ID</th>
                  <th className="py-2 pr-4">Created (UTC)</th>
                  <RbacGate role={claims.role} allow={['OWNER', 'ADMIN']}>
                    <th className="py-2 text-right">Actions</th>
                  </RbacGate>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/[0.06]">
                {endpoints.map((endpoint) => {
                  const isEditing = editingId === endpoint.id;
                  const isDeleting = deletingEndpointId === endpoint.id;
                  return (
                    <Fragment key={endpoint.id}>
                      <tr>
                        <td className="py-2.5 pr-4 font-mono font-medium text-slate-900">
                          {endpoint.url}
                        </td>
                        <td className="py-2.5 pr-4">
                          <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-900/[0.08] bg-white/80 px-2 py-0.5 text-[11px] font-medium text-slate-800">
                            <GlassOrb
                              tone={endpoint.active ? 'emerald' : 'slate'}
                              active={endpoint.active}
                              size="sm"
                            />
                            <span>{endpoint.active ? 'Active' : 'Inactive'}</span>
                          </span>
                        </td>
                        <td
                          title={endpoint.id}
                          className="py-2.5 pr-4 font-mono text-[11px] text-slate-600"
                        >
                          {endpoint.id.slice(0, 8)}
                        </td>
                        <td className="tabular-nums py-2.5 pr-4 font-mono text-slate-700">
                          {endpoint.createdAt}
                        </td>
                        <RbacGate role={claims.role} allow={['OWNER', 'ADMIN']}>
                          <td className="py-2.5 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                aria-expanded={isEditing}
                                onClick={() => startEditEndpoint(endpoint)}
                                className="tp-nav-pill cursor-pointer rounded-md border border-slate-900/10 bg-white/80 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:border-slate-900/20 hover:text-slate-950"
                              >
                                {isEditing ? 'Cancel Edit' : 'Edit'}
                              </button>
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => void handleDeleteEndpoint(endpoint)}
                                className="tp-nav-pill cursor-pointer rounded-md border border-rose-900/15 bg-rose-50/80 px-2.5 py-1 text-[11px] font-semibold text-rose-800 hover:border-rose-900/25 hover:bg-rose-100/80 disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                {isDeleting ? 'Deleting...' : 'Delete'}
                              </button>
                            </div>
                          </td>
                        </RbacGate>
                      </tr>

                      <RbacGate role={claims.role} allow={['OWNER', 'ADMIN']}>
                        {isEditing && (
                          <tr>
                            <td colSpan={5} className="pb-3 pt-1">
                              <form
                                onSubmit={(event) => void handleSaveEndpointEdit(event, endpoint.id)}
                                aria-label={`Edit endpoint ${endpoint.id}`}
                                className="tp-drawer tp-recessed space-y-3 rounded-xl p-4"
                              >
                                <div className="grid gap-3 md:grid-cols-12 md:items-end">
                                  <div className="space-y-1 md:col-span-5">
                                    <label
                                      htmlFor={`tp-webhook-edit-url-${endpoint.id}`}
                                      className="block text-xs font-medium text-slate-700"
                                    >
                                      Edit Endpoint URL
                                    </label>
                                    <input
                                      id={`tp-webhook-edit-url-${endpoint.id}`}
                                      name="edit_url"
                                      type="text"
                                      value={editUrl}
                                      onChange={(event) => setEditUrl(event.target.value)}
                                      className="tp-recessed w-full rounded-lg bg-[#FAFBFD] px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900/30 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                                    />
                                  </div>

                                  <div className="space-y-1 md:col-span-5">
                                    <label
                                      htmlFor={`tp-webhook-edit-secret-${endpoint.id}`}
                                      className="block text-xs font-medium text-slate-700"
                                    >
                                      Rotate signing secret (optional)
                                    </label>
                                    <input
                                      id={`tp-webhook-edit-secret-${endpoint.id}`}
                                      name="edit_signing_secret"
                                      type="password"
                                      autoComplete="new-password"
                                      value={editSecret}
                                      onChange={(event) => setEditSecret(event.target.value)}
                                      placeholder="Leave blank to keep existing secret"
                                      className="tp-recessed w-full rounded-lg bg-[#FAFBFD] px-3 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900/30 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                                    />
                                  </div>

                                  <div className="flex items-center gap-2 pb-1.5 md:col-span-2">
                                    <input
                                      id={`tp-webhook-edit-active-${endpoint.id}`}
                                      name="edit_active"
                                      type="checkbox"
                                      checked={editActive}
                                      onChange={(event) => setEditActive(event.target.checked)}
                                      className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900"
                                    />
                                    <label
                                      htmlFor={`tp-webhook-edit-active-${endpoint.id}`}
                                      className="text-xs font-medium text-slate-700"
                                    >
                                      Active
                                    </label>
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center justify-end gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setEditingId(null)}
                                    className="tp-nav-pill cursor-pointer rounded-lg border border-slate-900/10 bg-[#FAFBFD] px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-slate-900/20 hover:text-slate-950"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="submit"
                                    disabled={savingEdit}
                                    className="tp-nav-pill cursor-pointer rounded-lg border border-slate-900 bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
                                  >
                                    {savingEdit ? 'Saving...' : 'Save Changes'}
                                  </button>
                                </div>
                              </form>
                            </td>
                          </tr>
                        )}
                      </RbacGate>
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-label="Dead-Letter Queue (DLQ)" className="tp-island rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
            Dead-Letter Queue (DLQ)
          </h2>
          <span className="font-mono text-[10px] text-slate-500">GET /admin/webhooks/dlq</span>
        </div>

        <hr className="tp-hairline my-4" />

        <div className="tp-recessed mb-4 flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-[11px] text-slate-700">
          <GlassOrb tone="slate" active size="sm" />
          <span>
            Outbox delivery attempt logs are not exposed by v0.1.0 API; exhausted 5-attempt
            failures appear in the DLQ below.
          </span>
        </div>

        {replaySuccess !== null && (
          <div
            role="status"
            aria-label="DLQ replay queued"
            className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-900/15 bg-emerald-50/80 px-4 py-2.5 text-xs text-emerald-950"
          >
            <div className="flex items-center gap-2">
              <GlassOrb tone="emerald" active size="sm" />
              <span className="font-semibold">Replay queued</span>
              <span className="font-mono text-[11px] text-emerald-900">
                outboxEventId: {replaySuccess.outboxEventId}
              </span>
            </div>
            <span className="rounded border border-emerald-900/15 bg-white/80 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-emerald-900">
              {replaySuccess.status}
            </span>
          </div>
        )}

        {dlqError !== null && (
          <div className="mb-4">
            <InlineErrorBanner error={dlqError} />
          </div>
        )}

        {dlqEntries === null ? (
          dlqError === null && <p className="text-xs text-slate-500">Loading DLQ entries...</p>
        ) : dlqEntries.length === 0 ? (
          <p className="text-xs text-slate-500">No dead-lettered webhook deliveries.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-900/[0.08] text-[11px] font-semibold text-slate-500">
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 pr-4">HTTP Status</th>
                  <th className="py-2 pr-4">Last Error</th>
                  <th className="py-2 pr-4">Endpoint</th>
                  <th className="py-2 pr-4">Failed At (UTC)</th>
                  <th className="py-2 text-right">Inspector</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/[0.06]">
                {dlqEntries.map((entry) => {
                  const isExpanded = Boolean(expandedDlqIds[entry.id]);
                  const isPending = entry.status === 'PENDING';
                  const draftValue = dlqDrafts[entry.id] ?? serializeEditableJson(entry.payloadJson);
                  const entryError = dlqActionErrors[entry.id];
                  const entryNotice = dlqActionNotices[entry.id];

                  return (
                    <Fragment key={entry.id}>
                      <tr
                        onClick={() => toggleDlqInspect(entry)}
                        className="cursor-pointer transition-colors hover:bg-slate-900/[0.025]"
                      >
                        <td className="py-2.5 pr-4">
                          <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-900/[0.08] bg-white/80 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-800">
                            <GlassOrb
                              tone={isPending ? 'amber' : 'emerald'}
                              active={isPending}
                              size="sm"
                            />
                            <span>{entry.status}</span>
                          </span>
                        </td>
                        <td className="tabular-nums py-2.5 pr-4 font-mono text-slate-800">
                          {entry.lastHttpStatus !== null ? String(entry.lastHttpStatus) : '--'}
                        </td>
                        <td className="py-2.5 pr-4 text-slate-800">{entry.lastError}</td>
                        <td
                          title={entry.endpointId}
                          className="py-2.5 pr-4 font-mono text-[11px] text-slate-600"
                        >
                          {entry.endpointId.slice(0, 8)}
                        </td>
                        <td className="tabular-nums py-2.5 pr-4 font-mono text-slate-700">
                          {entry.failedAt}
                        </td>
                        <td className="py-2.5 text-right">
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            onClick={(event) => {
                              event.stopPropagation();
                              toggleDlqInspect(entry);
                            }}
                            className="tp-nav-pill cursor-pointer rounded-md border border-slate-900/10 bg-white/80 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:border-slate-900/20 hover:text-slate-950"
                          >
                            {isExpanded ? 'Hide' : 'Inspect'}
                          </button>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr>
                          <td colSpan={6} className="pb-3 pt-1">
                            <div className="tp-drawer tp-recessed space-y-3 rounded-xl p-4 text-[11px]">
                              <div className="grid gap-2 sm:grid-cols-3">
                                <div>
                                  <span className="font-semibold text-slate-500">DLQ ID:</span>{' '}
                                  <span className="font-mono text-slate-900">{entry.id}</span>
                                </div>
                                <div>
                                  <span className="font-semibold text-slate-500">
                                    Outbox Event ID:
                                  </span>{' '}
                                  <span className="font-mono text-slate-900">
                                    {entry.outboxEventId}
                                  </span>
                                </div>
                                <div>
                                  <span className="font-semibold text-slate-500">Endpoint ID:</span>{' '}
                                  <span className="font-mono text-slate-900">
                                    {entry.endpointId}
                                  </span>
                                </div>
                              </div>

                              <div>
                                <p className="font-semibold text-slate-500">Last Error</p>
                                <p className="mt-1 rounded-lg border border-slate-900/[0.08] bg-[#FAFBFD] p-2 font-mono text-slate-800">
                                  {entry.lastError}
                                </p>
                              </div>

                              <div>
                                <p className="font-semibold text-slate-500">Response Snippet</p>
                                <pre className="mt-1 overflow-x-auto rounded-lg border border-slate-900/[0.08] bg-[#FAFBFD] p-2.5 font-mono text-[11px] text-slate-800">
                                  {entry.responseSnippet !== null &&
                                  entry.responseSnippet.trim().length > 0
                                    ? entry.responseSnippet
                                    : '--'}
                                </pre>
                              </div>

                              {entryError !== undefined && <InlineErrorBanner error={entryError} />}

                              {entryNotice !== undefined && (
                                <div
                                  role="status"
                                  className="flex items-center gap-2 rounded-lg border border-emerald-900/15 bg-emerald-50/80 px-3 py-2 text-xs font-medium text-emerald-950"
                                >
                                  <GlassOrb tone="emerald" active size="sm" />
                                  <span>{entryNotice}</span>
                                </div>
                              )}

                              {isPending ? (
                                <RbacGate
                                  role={claims.role}
                                  allow={['OWNER', 'ADMIN']}
                                  fallback={
                                    <div>
                                      <p className="font-semibold text-slate-500">Payload JSON</p>
                                      <pre className="mt-1 overflow-x-auto rounded-lg border border-slate-900/[0.08] bg-[#FAFBFD] p-2.5 font-mono text-[11px] text-slate-800">
                                        {serializePrettyJson(entry.payloadJson)}
                                      </pre>
                                    </div>
                                  }
                                >
                                  <div className="space-y-2">
                                    <label
                                      htmlFor={`tp-dlq-payload-${entry.id}`}
                                      className="block font-semibold text-slate-600"
                                    >
                                      Payload JSON
                                    </label>
                                    <textarea
                                      id={`tp-dlq-payload-${entry.id}`}
                                      rows={6}
                                      value={draftValue}
                                      onChange={(event) =>
                                        setDlqDrafts((prev) => ({
                                          ...prev,
                                          [entry.id]: event.target.value,
                                        }))
                                      }
                                      className="tp-recessed w-full rounded-lg bg-[#FAFBFD] p-2.5 font-mono text-[11px] text-slate-900 focus:border-slate-900/30 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                                    />
                                    <div className="flex flex-wrap items-center justify-end gap-2">
                                      <button
                                        type="button"
                                        disabled={savingDlqId === entry.id}
                                        onClick={() => void handleSaveDlqPayload(entry)}
                                        className="tp-nav-pill cursor-pointer rounded-lg border border-slate-900/10 bg-[#FAFBFD] px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-slate-900/20 hover:text-slate-950 disabled:cursor-not-allowed disabled:opacity-60"
                                      >
                                        {savingDlqId === entry.id ? 'Saving...' : 'Save Payload'}
                                      </button>
                                      <button
                                        type="button"
                                        disabled={replayingDlqId === entry.id}
                                        onClick={() => void handleReplayDlqEntry(entry)}
                                        className="tp-nav-pill cursor-pointer rounded-lg border border-slate-900 bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
                                      >
                                        {replayingDlqId === entry.id ? 'Replaying...' : 'Replay'}
                                      </button>
                                    </div>
                                  </div>
                                </RbacGate>
                              ) : (
                                <div className="space-y-2">
                                  <p className="font-semibold text-slate-500">Payload JSON</p>
                                  <pre className="mt-1 overflow-x-auto rounded-lg border border-slate-900/[0.08] bg-[#FAFBFD] p-2.5 font-mono text-[11px] text-slate-800">
                                    {serializePrettyJson(entry.payloadJson)}
                                  </pre>
                                  <p className="text-[10px] text-slate-500">
                                    Entry already replayed to outbox; editing and replay are
                                    disabled.
                                  </p>
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
