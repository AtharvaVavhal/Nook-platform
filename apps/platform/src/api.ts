export const API_BASE: string = import.meta.env?.VITE_API_BASE || '/api/v1';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const MESSAGES: Record<string, string> = {
  INVALID_CREDENTIALS:
    'Wrong e-mail or password. A temporary password works once, within 24 hours.',
  INVALID_MFA_CODE: 'That code was not accepted. Wait for the next code and try again.',
  RATE_LIMITED: 'Too many attempts. Wait 15 minutes and try again.',
  CURRENT_PASSWORD_INVALID: 'The current password is not correct.',
  UNAUTHENTICATED: 'Your session ended. Sign in again.',
};

/** Codes whose message the API words for the administrator. Anything else stays generic. */
const SERVER_WORDED = new Set([
  'NEW_PASSWORD_REJECTED',
  'INVALID_INPUT',
  'DUPLICATE_HOSTEL',
  'DUPLICATE_ACCOUNT',
  'DUPLICATE_PROPERTY',
  'OWNER_REQUIRED',
  'INVALID_STATE',
  'CONFIRMATION_MISMATCH',
]);

let csrf: string | null = null;

async function send(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(`${API_BASE}/platform${path}`, { ...init, credentials: 'include' });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Cannot reach Nook. Check your connection.');
  }
}

/** One platform API call. The CSRF token is kept in memory only. */
export async function api<T = void>(path: string, body?: unknown, method?: 'POST'): Promise<T> {
  const verb = method ?? (body === undefined ? 'GET' : 'POST');
  const headers: Record<string, string> = {};
  if (verb === 'POST') {
    if (!csrf) {
      const issued = await send('/auth/csrf', {});
      csrf = ((await issued.json()) as { data: { csrfToken: string } }).data.csrfToken;
    }
    headers['X-CSRF-Token'] = csrf;
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await send(path, {
    method: verb,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = (await response.json().catch(() => ({}))) as {
    data?: T;
    code?: string;
    message?: string;
  };
  if (!response.ok) {
    const code = payload.code ?? 'UNKNOWN';
    if (code === 'INVALID_CSRF_TOKEN') csrf = null;
    const text =
      MESSAGES[code] ??
      (SERVER_WORDED.has(code) ? payload.message : undefined) ??
      `Request failed (${response.status}).`;
    throw new ApiError(response.status, code, text);
  }
  return payload.data as T;
}

export const post = <T = void>(path: string, body?: unknown) => api<T>(path, body, 'POST');
