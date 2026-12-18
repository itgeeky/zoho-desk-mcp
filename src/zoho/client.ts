import type { ZohoConfig } from '../config.js';

/**
 * Minimal Zoho Desk REST client.
 *
 * - Exchanges the long-lived refresh token (from a Zoho "Self Client") for a
 *   one-hour access token, caches it, and refreshes it shortly before expiry.
 *   Zoho limits how many access tokens one refresh token may mint in a short
 *   window, so the cache and the single in-flight refresh matter.
 * - Sends the required `orgId` header on every Desk call.
 * - Retries once on 401 with a fresh token.
 * - Treats 204 No Content (Zoho's answer for an empty list) as an empty result.
 */

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export class ZohoApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly retryAfterSeconds?: number
  ) {
    super(message);
    this.name = 'ZohoApiError';
  }
}

export type QueryValue = string | number | boolean | undefined | null;

interface CachedToken {
  accessToken: string;
  expiresAt: number; // epoch ms
}

const REFRESH_MARGIN_MS = 2 * 60 * 1000;

export class ZohoDeskClient {
  private token: CachedToken | null = null;
  private refreshing: Promise<string> | null = null;

  constructor(
    private readonly config: ZohoConfig,
    private readonly fetchImpl: FetchLike = globalThis.fetch.bind(globalThis),
    private readonly now: () => number = Date.now
  ) {}

  /** Returns a valid access token, refreshing it if needed (single-flight). */
  async getAccessToken(forceRefresh = false): Promise<string> {
    if (!forceRefresh && this.token && this.token.expiresAt - REFRESH_MARGIN_MS > this.now()) {
      return this.token.accessToken;
    }
    if (!this.refreshing) {
      this.refreshing = this.refreshAccessToken().finally(() => {
        this.refreshing = null;
      });
    }
    return this.refreshing;
  }

  private async refreshAccessToken(): Promise<string> {
    const body = new URLSearchParams({
      refresh_token: this.config.refreshToken,
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      grant_type: 'refresh_token'
    });
    const res = await this.fetchImpl(`${this.config.accountsUrl}/oauth/v2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      // fall through to error below
    }
    // Zoho answers token errors with HTTP 200 and an `error` field.
    if (!res.ok || typeof json.access_token !== 'string') {
      const code = typeof json.error === 'string' ? json.error : `http_${res.status}`;
      // Never include the response body or credentials in the error.
      throw new ZohoApiError(
        `Could not refresh the Zoho access token (${code}). Check ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN and ZOHO_ACCOUNTS_URL.`,
        res.ok ? 401 : res.status,
        code
      );
    }
    const expiresIn = typeof json.expires_in === 'number' ? json.expires_in : 3600;
    this.token = { accessToken: json.access_token, expiresAt: this.now() + expiresIn * 1000 };
    return this.token.accessToken;
  }

  buildUrl(path: string, query: Record<string, QueryValue> = {}): URL {
    const url = new URL(`${this.config.deskBaseUrl}/api/v1${path.startsWith('/') ? path : `/${path}`}`);
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === '') continue;
      url.searchParams.set(key, String(value));
    }
    return url;
  }

  /** GET a Desk API path. Returns `null` for 204 No Content. */
  async get<T = unknown>(path: string, query: Record<string, QueryValue> = {}): Promise<T | null> {
    const url = this.buildUrl(path, query);
    let res = await this.send(url, await this.getAccessToken());
    if (res.status === 401) {
      res = await this.send(url, await this.getAccessToken(true));
    }
    if (res.status === 204) return null;

    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }

    if (!res.ok) {
      const retryAfter = Number(res.headers.get('retry-after')) || undefined;
      const code = json?.errorCode ?? undefined;
      const detail = json?.message ? `: ${json.message}` : '';
      let hint = '';
      if (res.status === 429) hint = ' Zoho rate limit reached; try again later.';
      if (code === 'SCOPE_MISMATCH') hint = ' The refresh token is missing a required scope; regenerate it with the scopes in the README.';
      if (code === 'INVALID_OAUTH' || res.status === 401) hint = ' Zoho rejected the token; check the data center URLs and the refresh token.';
      throw new ZohoApiError(
        `Zoho Desk API ${res.status}${code ? ` ${code}` : ''}${detail}.${hint}`,
        res.status,
        code,
        retryAfter
      );
    }
    return json as T;
  }

  private send(url: URL, accessToken: string): Promise<Response> {
    return this.fetchImpl(url, {
      method: 'GET',
      headers: {
        Authorization: `Zoho-oauthtoken ${accessToken}`,
        orgId: this.config.orgId,
        Accept: 'application/json'
      }
    });
  }
}
