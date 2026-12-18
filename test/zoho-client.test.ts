import { describe, it, expect } from 'vitest';
import { ZohoDeskClient, ZohoApiError } from '../src/zoho/client.js';
import { zohoConfig, fakeZoho, json } from './helpers.js';

describe('ZohoDeskClient', () => {
  it('refreshes once, caches the token and sends orgId + Zoho-oauthtoken headers', async () => {
    const z = fakeZoho({ 'GET /api/v1/tickets': () => json({ data: [] }) });
    const client = new ZohoDeskClient(zohoConfig, z.fetch);
    await client.get('/tickets', { limit: 5 });
    await client.get('/tickets', { limit: 5 });
    expect(z.tokenCount()).toBe(1);

    const tokenCall = z.calls.find(c => c.url.pathname === '/oauth/v2/token')!;
    const body = new URLSearchParams(String(tokenCall.init?.body));
    expect(body.get('grant_type')).toBe('refresh_token');
    expect(body.get('refresh_token')).toBe('test-refresh-token');
    expect(tokenCall.url.origin).toBe('https://accounts.zoho.test');

    const apiCall = z.calls.find(c => c.url.pathname === '/api/v1/tickets')!;
    const headers = apiCall.init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Zoho-oauthtoken zoho-at-1');
    expect(headers.orgId).toBe('123456');
    expect(apiCall.url.searchParams.get('limit')).toBe('5');
  });

  it('makes a single refresh for concurrent requests', async () => {
    const z = fakeZoho({ 'GET /api/v1/myinfo': () => json({ id: '1' }) });
    const client = new ZohoDeskClient(zohoConfig, z.fetch);
    await Promise.all([client.get('/myinfo'), client.get('/myinfo'), client.get('/myinfo')]);
    expect(z.tokenCount()).toBe(1);
  });

  it('refreshes again when the cached token is near expiry', async () => {
    let now = 0;
    const z = fakeZoho({ 'GET /api/v1/myinfo': () => json({ id: '1' }) });
    const client = new ZohoDeskClient(zohoConfig, z.fetch, () => now);
    await client.get('/myinfo');
    now = 59 * 60 * 1000; // 59 minutes later, inside the 2-minute margin
    await client.get('/myinfo');
    expect(z.tokenCount()).toBe(2);
  });

  it('retries once with a fresh token on 401', async () => {
    let n = 0;
    const z = fakeZoho({
      'GET /api/v1/myinfo': () => (++n === 1 ? json({ errorCode: 'INVALID_OAUTH' }, 401) : json({ id: '7' }))
    });
    const client = new ZohoDeskClient(zohoConfig, z.fetch);
    await expect(client.get('/myinfo')).resolves.toEqual({ id: '7' });
    expect(z.tokenCount()).toBe(2);
  });

  it('returns null for 204 No Content (empty list)', async () => {
    const z = fakeZoho({ 'GET /api/v1/tickets': () => new Response(null, { status: 204 }) });
    const client = new ZohoDeskClient(zohoConfig, z.fetch);
    await expect(client.get('/tickets')).resolves.toBeNull();
  });

  it('reports token errors without leaking secrets', async () => {
    const z = fakeZoho({ 'POST /oauth/v2/token': () => json({ error: 'invalid_code' }) });
    const client = new ZohoDeskClient(zohoConfig, z.fetch);
    const err = await client.get('/myinfo').catch(e => e);
    expect(err).toBeInstanceOf(ZohoApiError);
    expect(err.code).toBe('invalid_code');
    expect(err.message).not.toContain('test-client-secret');
    expect(err.message).not.toContain('test-refresh-token');
  });

  it('surfaces rate limits with Retry-After', async () => {
    const z = fakeZoho({ 'GET /api/v1/tickets': () => json({ errorCode: 'TOO_MANY_REQUESTS', message: 'limit' }, 429, { 'Retry-After': '30' }) });
    const client = new ZohoDeskClient(zohoConfig, z.fetch);
    const err = await client.get('/tickets').catch(e => e);
    expect(err.status).toBe(429);
    expect(err.retryAfterSeconds).toBe(30);
  });
});
