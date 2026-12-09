import type {
  AdminSessionResponse,
  ApiErrorResponse,
  ApiKeyMetadata,
  CreateApiKeyRequest,
  CreateApiKeyResponse,
  CreateTenantRequest,
  LivenessResponse,
  ObservabilityOverview,
  ObservabilityProvidersResponse,
  ObservabilityRange,
  ObservabilityRequestsResponse,
  ObservabilityTimeseriesResponse,
  PricingResponse,
  ReadinessResponse,
  TenantBudgetSummary,
  TenantResponse,
  UpdateTenantBudgetsRequest,
  UpdateTenantRequest,
} from '@modelrelay/contracts';

export class AdminApiError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AdminApiError';
  }
}

export function getDefaultApiBaseUrl(): string {
  const envUrl = import.meta.env.VITE_API_BASE_URL as string | undefined;
  if (envUrl && envUrl.length > 0) {
    return envUrl;
  }
  if (typeof window !== 'undefined' && window.location.port !== '5173') {
    return '';
  }
  return 'http://localhost:3001';
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

async function adminFetch<T>(
  baseUrl: string,
  path: string,
  csrfToken: string | null,
  init?: RequestInit,
): Promise<T> {
  const headers = new Headers(init?.headers);
  const method = (init?.method ?? 'GET').toUpperCase();
  if (MUTATING_METHODS.has(method) && csrfToken) {
    headers.set('x-csrf-token', csrfToken);
  }
  if (init?.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }

  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    credentials: 'include',
    headers,
  });

  if (!response.ok) {
    let code = 'HTTP_ERROR';
    let message = `Request failed with status ${String(response.status)}`;
    try {
      const errBody = (await response.json()) as Partial<ApiErrorResponse>;
      if (errBody.error) {
        code = errBody.error.code || code;
        message = errBody.error.message || message;
      }
    } catch {
      // Ignore non-JSON error body
    }
    throw new AdminApiError(response.status, code, message);
  }

  return (await response.json()) as T;
}

export async function adminLogin(baseUrl: string, secret: string): Promise<AdminSessionResponse> {
  return adminFetch<AdminSessionResponse>(baseUrl, '/v1/admin/auth/login', null, {
    method: 'POST',
    body: JSON.stringify({ secret }),
  });
}

export async function adminLogout(baseUrl: string, csrfToken: string | null): Promise<void> {
  await adminFetch<AdminSessionResponse>(baseUrl, '/v1/admin/auth/logout', csrfToken, {
    method: 'POST',
  });
}

export async function fetchHealth(baseUrl: string): Promise<{
  liveness: LivenessResponse | null;
  readiness: ReadinessResponse | null;
}> {
  const [liveRes, readyRes] = await Promise.all([
    fetch(`${baseUrl}/health/live`),
    fetch(`${baseUrl}/health/ready`),
  ]);

  const liveness = liveRes.ok ? ((await liveRes.json()) as LivenessResponse) : null;
  const readiness =
    readyRes.ok || readyRes.status === 503 ? ((await readyRes.json()) as ReadinessResponse) : null;

  return { liveness, readiness };
}

export function fetchOverview(
  baseUrl: string,
  csrfToken: string | null,
  range: ObservabilityRange,
  signal?: AbortSignal,
): Promise<ObservabilityOverview> {
  return adminFetch<ObservabilityOverview>(
    baseUrl,
    `/v1/admin/observability/overview?range=${encodeURIComponent(range)}`,
    csrfToken,
    signal ? { signal } : undefined,
  );
}

export function fetchTimeseries(
  baseUrl: string,
  csrfToken: string | null,
  range: ObservabilityRange,
  signal?: AbortSignal,
): Promise<ObservabilityTimeseriesResponse> {
  return adminFetch<ObservabilityTimeseriesResponse>(
    baseUrl,
    `/v1/admin/observability/timeseries?range=${encodeURIComponent(range)}`,
    csrfToken,
    signal ? { signal } : undefined,
  );
}

export function fetchProviders(
  baseUrl: string,
  csrfToken: string | null,
  range: ObservabilityRange,
  signal?: AbortSignal,
): Promise<ObservabilityProvidersResponse> {
  return adminFetch<ObservabilityProvidersResponse>(
    baseUrl,
    `/v1/admin/observability/providers?range=${encodeURIComponent(range)}`,
    csrfToken,
    signal ? { signal } : undefined,
  );
}

export interface RequestsFilterParams {
  range?: ObservabilityRange;
  tenantId?: string;
  provider?: string;
  status?: 'SUCCEEDED' | 'FAILED';
  fallbackUsed?: boolean;
  page?: number;
  pageSize?: number;
}

export function fetchRequests(
  baseUrl: string,
  csrfToken: string | null,
  params: RequestsFilterParams,
  signal?: AbortSignal,
): Promise<ObservabilityRequestsResponse> {
  const qs = new URLSearchParams();
  if (params.range) qs.set('range', params.range);
  if (params.tenantId) qs.set('tenantId', params.tenantId);
  if (params.provider) qs.set('provider', params.provider);
  if (params.status) qs.set('status', params.status);
  if (params.fallbackUsed !== undefined) qs.set('fallbackUsed', String(params.fallbackUsed));
  if (params.page) qs.set('page', String(params.page));
  if (params.pageSize) qs.set('pageSize', String(params.pageSize));
  return adminFetch<ObservabilityRequestsResponse>(
    baseUrl,
    `/v1/admin/observability/requests?${qs.toString()}`,
    csrfToken,
    signal ? { signal } : undefined,
  );
}

export function fetchTenants(
  baseUrl: string,
  csrfToken: string | null,
  signal?: AbortSignal,
): Promise<TenantResponse[]> {
  return adminFetch<TenantResponse[]>(
    baseUrl,
    '/v1/admin/tenants',
    csrfToken,
    signal ? { signal } : undefined,
  );
}

export function createTenant(
  baseUrl: string,
  csrfToken: string | null,
  body: CreateTenantRequest,
): Promise<TenantResponse> {
  return adminFetch<TenantResponse>(baseUrl, '/v1/admin/tenants', csrfToken, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function updateTenant(
  baseUrl: string,
  csrfToken: string | null,
  tenantId: string,
  body: UpdateTenantRequest,
): Promise<TenantResponse> {
  return adminFetch<TenantResponse>(
    baseUrl,
    `/v1/admin/tenants/${encodeURIComponent(tenantId)}`,
    csrfToken,
    {
      method: 'PATCH',
      body: JSON.stringify(body),
    },
  );
}

export function fetchApiKeys(
  baseUrl: string,
  csrfToken: string | null,
  tenantId: string,
  signal?: AbortSignal,
): Promise<ApiKeyMetadata[]> {
  return adminFetch<ApiKeyMetadata[]>(
    baseUrl,
    `/v1/admin/tenants/${encodeURIComponent(tenantId)}/api-keys`,
    csrfToken,
    signal ? { signal } : undefined,
  );
}

export function createApiKey(
  baseUrl: string,
  csrfToken: string | null,
  tenantId: string,
  body: CreateApiKeyRequest,
): Promise<CreateApiKeyResponse> {
  return adminFetch<CreateApiKeyResponse>(
    baseUrl,
    `/v1/admin/tenants/${encodeURIComponent(tenantId)}/api-keys`,
    csrfToken,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
}

export function revokeApiKey(
  baseUrl: string,
  csrfToken: string | null,
  apiKeyId: string,
): Promise<ApiKeyMetadata> {
  return adminFetch<ApiKeyMetadata>(
    baseUrl,
    `/v1/admin/api-keys/${encodeURIComponent(apiKeyId)}`,
    csrfToken,
    {
      method: 'DELETE',
    },
  );
}

export function fetchTenantBudget(
  baseUrl: string,
  csrfToken: string | null,
  tenantId: string,
  signal?: AbortSignal,
): Promise<TenantBudgetSummary> {
  return adminFetch<TenantBudgetSummary>(
    baseUrl,
    `/v1/admin/tenants/${encodeURIComponent(tenantId)}/budgets`,
    csrfToken,
    signal ? { signal } : undefined,
  );
}

export function updateTenantBudget(
  baseUrl: string,
  csrfToken: string | null,
  tenantId: string,
  body: UpdateTenantBudgetsRequest,
): Promise<TenantBudgetSummary> {
  return adminFetch<TenantBudgetSummary>(
    baseUrl,
    `/v1/admin/tenants/${encodeURIComponent(tenantId)}/budgets`,
    csrfToken,
    {
      method: 'PATCH',
      body: JSON.stringify(body),
    },
  );
}

export function fetchPricing(
  baseUrl: string,
  csrfToken: string | null,
  signal?: AbortSignal,
): Promise<PricingResponse[]> {
  return adminFetch<PricingResponse[]>(
    baseUrl,
    '/v1/admin/pricing',
    csrfToken,
    signal ? { signal } : undefined,
  );
}
