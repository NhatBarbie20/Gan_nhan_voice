/**
 * Typed API client targeting FastAPI /api/v1 with JWT Bearer auth,
 * single-flight automatic refresh, and explicit request timeouts.
 * Run `npm run gen:api` to refresh `src/api/schema.d.ts` from `docs/contracts/openapi.yaml`.
 */

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "/api/v1";

export const ACCESS_TOKEN_KEY = "voicelabel_access_token";
export const REFRESH_TOKEN_KEY = "voicelabel_refresh_token";
export const ACTIVE_PROJECT_KEY = "voicelabel_active_project";

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export function getAccessToken(): string | null {
  try {
    return localStorage.getItem(ACCESS_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getRefreshToken(): string | null {
  try {
    return localStorage.getItem(REFRESH_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setTokens(accessToken: string, refreshToken: string): void {
  try {
    localStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
    localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
  } catch {
    // Ignore storage quota errors in restricted contexts.
  }
}

export function clearTokens(): void {
  try {
    localStorage.removeItem(ACCESS_TOKEN_KEY);
    localStorage.removeItem(REFRESH_TOKEN_KEY);
  } catch {
    // Ignore.
  }
}

type UnauthorizedListener = () => void;
let unauthorizedListener: UnauthorizedListener | null = null;
export function setUnauthorizedListener(fn: UnauthorizedListener | null): void {
  unauthorizedListener = fn;
}

let refreshInFlight: Promise<string | null> | null = null;

async function refreshAccessToken(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;

  const rt = getRefreshToken();
  if (!rt) return null;

  refreshInFlight = (async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: rt }),
      });
      if (!res.ok) {
        clearTokens();
        return null;
      }
      const data = (await res.json()) as {
        access_token: string;
        refresh_token: string;
      };
      setTokens(data.access_token, data.refresh_token);
      return data.access_token;
    } catch {
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

async function parseErrorDetail(response: Response): Promise<string> {
  const raw = await response.text().catch(() => response.statusText);
  try {
    const parsed = JSON.parse(raw) as { detail?: string };
    if (parsed.detail) return parsed.detail;
  } catch {
    // Keep raw text when response is not JSON.
  }
  return raw || `HTTP ${response.status}`;
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { skipAuth?: boolean } = {},
  token?: string,
  timeoutMs = 30_000,
): Promise<T> {
  const { skipAuth, ...fetchOptions } = options;
  const isAuthEndpoint = path.startsWith("/auth/login") || path.startsWith("/auth/refresh");

  const doRequest = async (bearer: string | null): Promise<Response> => {
    const headers = new Headers(fetchOptions.headers);
    if (
      !headers.has("Content-Type") &&
      fetchOptions.body &&
      !(fetchOptions.body instanceof FormData)
    ) {
      headers.set("Content-Type", "application/json");
    }
    if (!skipAuth && bearer) {
      headers.set("Authorization", `Bearer ${bearer}`);
    }
    const signal =
      fetchOptions.signal ??
      (typeof AbortSignal !== "undefined" && "timeout" in AbortSignal
        ? AbortSignal.timeout(timeoutMs)
        : undefined);

    return fetch(`${API_BASE_URL}${path}`, {
      ...fetchOptions,
      headers,
      signal,
    });
  };

  let activeToken = skipAuth ? null : (token ?? getAccessToken());
  let response = await doRequest(activeToken);

  if (response.status === 401 && !skipAuth && !isAuthEndpoint && !token) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      activeToken = refreshed;
      response = await doRequest(activeToken);
    } else {
      clearTokens();
      unauthorizedListener?.();
    }
  }

  if (!response.ok) {
    const detail = await parseErrorDetail(response);
    throw new ApiError(detail, response.status);
  }

  if (response.status === 204) {
    return undefined as T;
  }
  return (await response.json()) as T;
}

export async function apiUploadFormData<T>(
  path: string,
  formData: FormData,
  token?: string,
): Promise<T> {
  return apiFetch<T>(path, { method: "POST", body: formData }, token, 60_000);
}
