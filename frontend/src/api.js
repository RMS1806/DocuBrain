/**
 * Everything the UI needs to talk to the backend: base URL, session, requests.
 *
 * In production (Vercel):  set VITE_API_URL in the Vercel dashboard.
 * In development:          falls back to http://localhost (Nginx from docker compose).
 */
const DEV_DEFAULT = import.meta.env.DEV ? 'http://localhost' : '';
const API_BASE = (import.meta.env.VITE_API_URL || DEV_DEFAULT).replace(/\/+$/, '');

/* ─── Session ──────────────────────────────────────────────────────────────
 * The access token lives 15 minutes. A 7-day refresh token sits in an httpOnly cookie,
 * so every auth call needs credentials: 'include' for the browser to store and send it. */
const TOKEN_KEY = 'token';

export const getToken = () => localStorage.getItem(TOKEN_KEY);

const readClaims = (token) => {
  try {
    const base64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(base64), c => c.charCodeAt(0))));
  } catch {
    return {};
  }
};

export const getUserEmail = () => readClaims(getToken() ?? '').sub ?? '';

/** App.jsx listens for this and returns the user to the sign-in page. */
export const SESSION_ENDED = 'docubrain:session-ended';

const endSession = () => {
  localStorage.removeItem(TOKEN_KEY);
  window.dispatchEvent(new Event(SESSION_ENDED));
};

/** Error text from a FastAPI response: `detail` is a string, or a list of field errors. */
export const errorMessage = (body, fallback) => {
  const detail = body?.detail;
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) return detail.map(e => e.msg ?? String(e)).join(' · ');
  return fallback;
};

/** What to tell the user. fetch() rejects with a TypeError only when the server can't be reached. */
export const describe = (err) =>
  err instanceof TypeError ? "Can't reach the server. Check your connection and try again." : err.message;

const authenticate = async (path, options, fallback) => {
  const res = await fetch(`${API_BASE}${path}`, { method: 'POST', credentials: 'include', ...options });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(errorMessage(body, fallback));
  localStorage.setItem(TOKEN_KEY, body.access_token);
};

export const login = (email, password) =>
  authenticate('/auth/login', { body: new URLSearchParams({ username: email, password }) }, 'Invalid credentials');

export const register = (email, password) =>
  authenticate('/auth/register', {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  }, 'Registration failed');

/** Signs out here at once; the server hears about it in the background, even if the page closes. */
export const logout = () => {
  fetch(`${API_BASE}/auth/logout`, { method: 'POST', credentials: 'include', keepalive: true }).catch(() => { /* offline */ });
  endSession();
};

/**
 * Swap the refresh cookie for a new access token. Each refresh token works once, so
 * concurrent refreshes would sign the user out: calls in this tab share one request, and
 * a browser-wide lock makes other tabs wait and then reuse the token this one stored.
 */
let refreshing = null;

const refreshSession = (staleToken) => {
  const run = async () => {
    const current = getToken();
    if (current && current !== staleToken) return current;
    const res = await fetch(`${API_BASE}/auth/refresh`, { method: 'POST', credentials: 'include' });
    if (res.status === 401) { endSession(); return null; }
    if (!res.ok) throw new Error('The server is unavailable. Please try again.');
    const { access_token: token } = await res.json();
    localStorage.setItem(TOKEN_KEY, token);
    return token;
  };
  refreshing ??= (navigator.locks ? navigator.locks.request('docubrain-refresh', run) : run())
    .finally(() => { refreshing = null; });
  return refreshing;
};

/** A token good for at least 30 more seconds, or null if the session is over. */
export const getFreshToken = async () => {
  const token = getToken();
  if (!token) return null;
  const { exp = 0 } = readClaims(token);
  return exp * 1000 > Date.now() + 30_000 ? token : refreshSession(token);
};

/* ─── Requests ───────────────────────────────────────────────────────────── */

/** fetch() with the access token. Refreshes and retries once if the server says 401. */
export const authFetch = async (path, options = {}) => {
  const send = (token) => fetch(`${API_BASE}${path}`, {
    ...options,
    headers: { ...options.headers, Authorization: `Bearer ${token}` },
  });
  const token = await getFreshToken();
  if (!token) throw new Error('Your session has ended. Please sign in again.');
  const res = await send(token);
  if (res.status !== 401) return res;
  const renewed = await refreshSession(token);
  if (!renewed) throw new Error('Your session has ended. Please sign in again.');
  return send(renewed);
};

/** JSON request → parsed body. Throws an Error with a readable message on failure. */
export const apiJson = async (path, { json, ...options } = {}) => {
  const res = await authFetch(path, json === undefined ? options : {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers },
    body: JSON.stringify(json),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(errorMessage(body, `Request failed (${res.status})`));
  return body;
};

/** The notifications socket lives on the API host, which isn't the page's host. */
export const notificationsUrl = (token) => {
  const url = new URL('/ws/notifications', API_BASE || window.location.origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('token', token);
  return url.href;
};
