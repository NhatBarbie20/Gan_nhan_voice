/**
 * Lightweight typed API client targeting FastAPI /api/v1 with explicit request timeouts.
 * Run `npm run gen:api` to refresh `src/api/schema.d.ts` from `docs/contracts/openapi.yaml`.
 */

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "/api/v1";

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  token?: string,
  timeoutMs = 30_000,
): Promise<T> {
  const headers = new Headers(options.headers);
  if (!headers.has("Content-Type") && options.body && !(options.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const signal =
    options.signal ?? (typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? AbortSignal.timeout(timeoutMs) : undefined);

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers,
    signal,
  });

  if (!response.ok) {
    const raw = await response.text().catch(() => response.statusText);
    let detail = raw;
    try {
      const parsed = JSON.parse(raw) as { detail?: string };
      if (parsed.detail) detail = parsed.detail;
    } catch {
      // Keep raw text when response is not JSON.
    }
    throw new Error(detail || `HTTP ${response.status}`);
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
