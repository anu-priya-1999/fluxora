import {
  COST_DASHBOARD_PATH,
  type OrganizationCostSummaryResponse,
} from "@fluxora/shared-types";

export type CostApiResultReason =
  | "unauthenticated"
  | "forbidden"
  | "rate_limited"
  | "invalid_request"
  | "server_error"
  | "network_error";

export type CostApiResult =
  | { readonly ok: true; readonly data: OrganizationCostSummaryResponse }
  | {
      readonly ok: false;
      readonly reason: CostApiResultReason;
      readonly message: string;
      readonly retryAfterSeconds?: number | undefined;
    };

function cleanUrl(apiUrl: string, path: string): string {
  const base = apiUrl.replace(/\/+$/, "");
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${base}${normalizedPath}`;
}

function extractErrorMessage(payload: unknown): string | undefined {
  if (
    typeof payload === "object" &&
    payload !== null &&
    "error" in payload &&
    typeof (payload as { error: unknown }).error === "object" &&
    (payload as { error: unknown }).error !== null &&
    "message" in ((payload as { error: unknown }).error as Record<string, unknown>)
  ) {
    const msg = ((payload as { error: { message: unknown } }).error).message;
    if (typeof msg === "string") {
      return msg;
    }
  }
  return undefined;
}

export async function fetchOrganizationCosts(input: {
  readonly apiUrl: string;
  readonly getToken: () => Promise<string | null>;
  readonly days?: number | undefined;
  readonly fetchImpl?: ((url: string, init: RequestInit) => Promise<Response>) | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<CostApiResult> {
  const days = input.days ?? 30;
  if (!Number.isInteger(days) || days < 1 || days > 366) {
    return {
      ok: false,
      reason: "invalid_request",
      message: "Period days must be an integer between 1 and 366.",
    };
  }

  let token: string | null;
  try {
    token = await input.getToken();
  } catch {
    return {
      ok: false,
      reason: "unauthenticated",
      message: "Authentication token could not be retrieved.",
    };
  }

  if (!token) {
    return {
      ok: false,
      reason: "unauthenticated",
      message: "Authentication required.",
    };
  }

  const doFetch = input.fetchImpl ?? fetch;
  const url = `${cleanUrl(input.apiUrl, COST_DASHBOARD_PATH)}?days=${days}`;

  let response: Response;
  try {
    response = await doFetch(url, {
      method: "GET",
      headers: {
        authorization: `Bearer ${token}`,
      },
      ...(input.signal ? { signal: input.signal } : {}),
    });
  } catch (error) {
    return {
      ok: false,
      reason: "network_error",
      message: error instanceof Error ? error.message : "Network request failed.",
    };
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (response.ok) {
    return {
      ok: true,
      data: payload as OrganizationCostSummaryResponse,
    };
  }

  const message =
    extractErrorMessage(payload) ??
    `Cost request failed with status ${response.status}.`;

  if (response.status === 401) {
    return { ok: false, reason: "unauthenticated", message };
  }
  if (response.status === 403) {
    return { ok: false, reason: "forbidden", message };
  }
  if (response.status === 429) {
    const retryHeader = response.headers.get("retry-after");
    const parsedRetry = retryHeader ? Number(retryHeader) : NaN;
    return {
      ok: false,
      reason: "rate_limited",
      message,
      retryAfterSeconds: Number.isFinite(parsedRetry) ? parsedRetry : undefined,
    };
  }
  if (response.status === 400) {
    return { ok: false, reason: "invalid_request", message };
  }

  return { ok: false, reason: "server_error", message };
}
