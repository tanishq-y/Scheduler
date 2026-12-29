const base = '/api/v1';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export function accessLost(error: unknown) {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

export function writeRejected(error: unknown) {
  return error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(base + path, init);
  const body = response.headers.get('content-type')?.includes('application/json') ? await response.json() : undefined;
  if (!response.ok) {
    throw new ApiError(response.status, body?.code ?? 'REQUEST_FAILED',
      body?.message ?? 'The request could not be completed.');
  }
  return body as T;
}

export function get<T>(path: string, signal?: AbortSignal) {
  return request<T>(path, { signal });
}

export async function send<T = void>(path: string, body?: object, method = 'POST', extraHeaders?: HeadersInit) {
  const csrf = await get<{ headerName: string; token: string }>('/csrf');
  const headers = new Headers(extraHeaders);
  headers.set(csrf.headerName, csrf.token);
  const formData = body instanceof URLSearchParams || body instanceof FormData;
  if (body && !formData) headers.set('Content-Type', 'application/json');
  return request<T>(path, { method, headers, body: formData ? body : body && JSON.stringify(body) });
}

export type Session = { email: string; userId: string };

export function errorMessage(error: unknown) {
  return error instanceof ApiError ? error.message : 'Could not reach the server. Try again.';
}
