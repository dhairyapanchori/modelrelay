import type {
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
  return envUrl && envUrl.length > 0 ? envUrl : 'http://localhost:3001';
}

async function adminFetch<T>(
  baseUrl: string,
  path: string,
  adminSecret: string,
  init?: RequestInit,
): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set('x-admin-secret', adminSecret);
  if (init?.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }

  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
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
  adminSecret: string,
  range: ObservabilityRange,
): Promise<ObservabilityOverview> {
  return adminFetch<ObservabilityOverview>(
    baseUrl,
    `/v1/admin/observability/overview?range=${encodeURIComponent(range)}`,
    adminSecret,
  );
}

export function fetchTimeseries(
  baseUrl: string,
  adminSecret: string,
  range: ObservabilityRange,
): Promise<ObservabilityTimeseriesResponse> {
  return adminFetch<ObservabilityTimeseriesResponse>(
    baseUrl,
    `/v1/admin/observability/timeseries?range=${encodeURIComponent(range)}`,
    adminSecret,
  );
}

export function fetchProviders(
  baseUrl: string,
  adminSecret: string,
  range: ObservabilityRange,
): Promise<ObservabilityProvidersResponse> {
  return adminFetch<ObservabilityProvidersResponse>(
    baseUrl,
    `/v1/admin/observability/providers?range=${encodeURIComponent(range)}`,
    adminSecret,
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
  adminSecret: string,
  params: RequestsFilterParams,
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
    adminSecret,
  );
}

export function fetchTenants(baseUrl: string, adminSecret: string): Promise<TenantResponse[]> {
  return adminFetch<TenantResponse[]>(baseUrl, '/v1/admin/tenants', adminSecret);
}

export function createTenant(
  baseUrl: string,
  adminSecret: string,
  body: CreateTenantRequest,
): Promise<TenantResponse> {
  return adminFetch<TenantResponse>(baseUrl, '/v1/admin/tenants', adminSecret, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function updateTenant(
  baseUrl: string,
  adminSecret: string,
  tenantId: string,
  body: UpdateTenantRequest,
): Promise<TenantResponse> {
  return adminFetch<TenantResponse>(
    baseUrl,
    `/v1/admin/tenants/${encodeURIComponent(tenantId)}`,
    adminSecret,
    {
      method: 'PATCH',
      body: JSON.stringify(body),
    },
  );
}

export function fetchApiKeys(
  baseUrl: string,
  adminSecret: string,
  tenantId: string,
): Promise<ApiKeyMetadata[]> {
  return adminFetch<ApiKeyMetadata[]>(
    baseUrl,
    `/v1/admin/tenants/${encodeURIComponent(tenantId)}/api-keys`,
    adminSecret,
  );
}

export function createApiKey(
  baseUrl: string,
  adminSecret: string,
  tenantId: string,
  body: CreateApiKeyRequest,
): Promise<CreateApiKeyResponse> {
  return adminFetch<CreateApiKeyResponse>(
    baseUrl,
    `/v1/admin/tenants/${encodeURIComponent(tenantId)}/api-keys`,
    adminSecret,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
}

export function revokeApiKey(
  baseUrl: string,
  adminSecret: string,
  apiKeyId: string,
): Promise<ApiKeyMetadata> {
  return adminFetch<ApiKeyMetadata>(
    baseUrl,
    `/v1/admin/api-keys/${encodeURIComponent(apiKeyId)}`,
    adminSecret,
    {
      method: 'DELETE',
    },
  );
}

export function fetchTenantBudget(
  baseUrl: string,
  adminSecret: string,
  tenantId: string,
): Promise<TenantBudgetSummary> {
  return adminFetch<TenantBudgetSummary>(
    baseUrl,
    `/v1/admin/tenants/${encodeURIComponent(tenantId)}/budgets`,
    adminSecret,
  );
}

export function updateTenantBudget(
  baseUrl: string,
  adminSecret: string,
  tenantId: string,
  body: UpdateTenantBudgetsRequest,
): Promise<TenantBudgetSummary> {
  return adminFetch<TenantBudgetSummary>(
    baseUrl,
    `/v1/admin/tenants/${encodeURIComponent(tenantId)}/budgets`,
    adminSecret,
    {
      method: 'PATCH',
      body: JSON.stringify(body),
    },
  );
}

export function fetchPricing(baseUrl: string, adminSecret: string): Promise<PricingResponse[]> {
  return adminFetch<PricingResponse[]>(baseUrl, '/v1/admin/pricing', adminSecret);
}
