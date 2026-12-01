import { Capacitor } from '@capacitor/core';
import { Network } from '@capacitor/network';
import { Preferences } from '@capacitor/preferences';
import { StatusBar, Style } from '@capacitor/status-bar';
import type { AuthUser } from '../api';

const KEY_SERVER_URL = 'visor_server_url';
const KEY_AUTH_TOKEN = 'visor_auth_token';
const KEY_CACHED_USER = 'visor_cached_user';

let cachedServerUrl = '';
let cachedAuthToken: string | null = null;
let cachedUser: AuthUser | null = null;
let networkOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
let serverReachable = true;
let initialized = false;

export interface ConnectivityState {
  online: boolean;
  networkOnline: boolean;
  serverReachable: boolean;
}

const networkListeners = new Set<(state: ConnectivityState) => void>();

export function isNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function isMobileLayout(): boolean {
  if (isNativeApp()) return true;
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(max-width: 820px)').matches;
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

async function readPref(key: string): Promise<string | null> {
  if (isNativeApp()) {
    const res = await Preferences.get({ key });
    return res.value;
  }
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

async function writePref(key: string, value: string | null): Promise<void> {
  if (isNativeApp()) {
    if (value === null) await Preferences.remove({ key });
    else await Preferences.set({ key, value });
    return;
  }
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota issues in private browsing
  }
}

function getConnectivity(): ConnectivityState {
  return {
    online: networkOnline && serverReachable,
    networkOnline,
    serverReachable,
  };
}

function emitConnectivity(): void {
  const snapshot = getConnectivity();
  for (const fn of networkListeners) {
    try {
      fn(snapshot);
    } catch {
      // Ignore listener errors
    }
  }
}

export function markServerReachable(reachable: boolean): void {
  if (serverReachable === reachable) return;
  serverReachable = reachable;
  emitConnectivity();
}

export async function initPlatform(): Promise<void> {
  if (initialized) return;
  initialized = true;

  const [savedUrl, savedToken, savedUserRaw] = await Promise.all([
    readPref(KEY_SERVER_URL),
    readPref(KEY_AUTH_TOKEN),
    readPref(KEY_CACHED_USER),
  ]);

  if (savedUrl) {
    cachedServerUrl = normalizeServerUrl(savedUrl);
  } else if (isNativeApp()) {
    cachedServerUrl = 'http://192.168.1.11:3001';
  } else {
    cachedServerUrl = '';
  }

  cachedAuthToken = savedToken || null;
  if (savedUserRaw) {
    try {
      cachedUser = JSON.parse(savedUserRaw) as AuthUser;
    } catch {
      cachedUser = null;
    }
  }

  if (isNativeApp()) {
    try {
      const status = await Network.getStatus();
      networkOnline = status.connected;
      await Network.addListener('networkStatusChange', (st) => {
        networkOnline = st.connected;
        if (st.connected) serverReachable = true;
        emitConnectivity();
      });
    } catch {
      networkOnline = navigator.onLine;
    }
    try {
      await StatusBar.setBackgroundColor({ color: '#142630' });
      await StatusBar.setStyle({ style: Style.Dark });
    } catch {
      // Ignore on unsupported devices
    }
  }

  window.addEventListener('online', () => {
    networkOnline = true;
    serverReachable = true;
    emitConnectivity();
  });
  window.addEventListener('offline', () => {
    networkOnline = false;
    emitConnectivity();
  });
}

export function getServerUrl(): string {
  return cachedServerUrl;
}

export async function setServerUrl(url: string): Promise<string> {
  const normalized = normalizeServerUrl(url);
  cachedServerUrl = normalized;
  serverReachable = true;
  await writePref(KEY_SERVER_URL, normalized || null);
  emitConnectivity();
  return normalized;
}

export function getApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return cachedServerUrl ? `${cachedServerUrl}${cleanPath}` : cleanPath;
}

export function getAuthToken(): string | null {
  return cachedAuthToken;
}

export async function setAuthToken(token: string | null): Promise<void> {
  cachedAuthToken = token;
  await writePref(KEY_AUTH_TOKEN, token);
}

export function getCachedUser(): AuthUser | null {
  return cachedUser;
}

export async function setCachedUser(user: AuthUser | null): Promise<void> {
  cachedUser = user;
  await writePref(KEY_CACHED_USER, user ? JSON.stringify(user) : null);
}

export function isOnline(): boolean {
  return networkOnline && serverReachable;
}

export function getConnectivityState(): ConnectivityState {
  return getConnectivity();
}

export function onNetworkChange(listener: (state: ConnectivityState) => void): () => void {
  networkListeners.add(listener);
  return () => networkListeners.delete(listener);
}

export async function testServerConnection(
  urlOverride?: string,
): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const base = urlOverride !== undefined ? normalizeServerUrl(urlOverride) : cachedServerUrl;
  const target = base ? `${base}/api/health` : '/api/health';
  const started = performance.now();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(target, { method: 'GET', signal: controller.signal, cache: 'no-store' });
    const latencyMs = Math.round(performance.now() - started);
    if (!res.ok) return { ok: false, latencyMs, error: `HTTP ${res.status}` };
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean };
    if (!data.ok) return { ok: false, latencyMs, error: 'Respuesta inesperada del servidor' };
    markServerReachable(true);
    return { ok: true, latencyMs };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - started);
    return {
      ok: false,
      latencyMs,
      error: err instanceof Error && err.name === 'AbortError' ? 'Tiempo agotado (4.5s)' : 'Sin respuesta del servidor',
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export function isNetworkError(err: unknown): boolean {
  if (!networkOnline) return true;
  if (!(err instanceof Error)) return false;
  if (err.name === 'AbortError' || err.name === 'TypeError') return true;
  const msg = err.message.toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('load failed') ||
    msg.includes('network request failed') ||
    msg.includes('err_internet_disconnected') ||
    msg.includes('err_connection') ||
    msg.includes('err_name_not_resolved')
  );
}
