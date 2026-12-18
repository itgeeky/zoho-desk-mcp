import type { ZohoConfig } from '../src/config.js';

export const zohoConfig: ZohoConfig = {
  clientId: 'test-client-id',
  clientSecret: 'test-client-secret',
  refreshToken: 'test-refresh-token',
  orgId: '123456',
  accountsUrl: 'https://accounts.zoho.test',
  deskBaseUrl: 'https://desk.zoho.test'
};

export interface Call {
  url: URL;
  init?: RequestInit;
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

/**
 * A fake Zoho: routes on "METHOD path" and records every call.
 * Token endpoint is handled automatically unless overridden.
 */
export function fakeZoho(routes: Record<string, (url: URL, init?: RequestInit) => Response | Promise<Response>>) {
  const calls: Call[] = [];
  let tokenCount = 0;
  const fetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const key = `${init?.method ?? 'GET'} ${url.pathname}`;
    if (routes[key]) return routes[key](url, init);
    if (key === 'POST /oauth/v2/token') {
      tokenCount++;
      return json({ access_token: `zoho-at-${tokenCount}`, expires_in: 3600, api_domain: 'https://www.zohoapis.test', token_type: 'Bearer' });
    }
    return json({ errorCode: 'URL_NOT_FOUND', message: `No fake route for ${key}` }, 404);
  };
  return { fetch, calls, tokenCount: () => tokenCount };
}
