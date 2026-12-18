import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/app.js';
import { fakeZoho, json } from './helpers.js';

const PASSWORD = 'correct horse battery staple';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

let server: Server;
let base: string;

const zoho = fakeZoho({
  'GET /api/v1/myinfo': () => json({ id: '42', firstName: 'Carla', lastName: 'Ruiz', emailId: 'carla@x.test' }),
  'GET /api/v1/tickets': () =>
    json({ data: [
      { id: '1', ticketNumber: '101', subject: 'Open one', status: 'Open', statusType: 'Open', assigneeId: '42' },
      { id: '2', ticketNumber: '102', subject: 'Closed one', status: 'Closed', statusType: 'Closed', assigneeId: '42' }
    ] })
});

beforeAll(async () => {
  server = createServer();
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  const config = loadConfig({
    PORT: String(port),
    PUBLIC_URL: base,
    CONNECTOR_PASSWORD: PASSWORD,
    SIGNING_SECRET: 'x'.repeat(64),
    ZOHO_CLIENT_ID: 'cid',
    ZOHO_CLIENT_SECRET: 'csecret',
    ZOHO_REFRESH_TOKEN: 'rt',
    ZOHO_ORG_ID: '123',
    ZOHO_ACCOUNTS_URL: 'https://accounts.zoho.test'
  });
  const { app } = createApp(config, { fetch: zoho.fetch });
  server.on('request', app);
});

afterAll(() => new Promise<void>(r => server.close(() => r())));

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

async function register(redirectUris = [CALLBACK]) {
  return fetch(`${base}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: redirectUris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] })
  });
}

async function signIn(clientId: string, challenge: string, password = PASSWORD) {
  const authUrl = new URL(`${base}/authorize`);
  authUrl.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: CALLBACK,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'xyz',
    resource: `${base}/mcp`
  }).toString();
  const page = await fetch(authUrl);
  expect(page.status).toBe(200);
  const html = await page.text();
  const request = /name="request" value="([^"]+)"/.exec(html)![1]!.replace(/&amp;/g, '&');
  return fetch(`${base}/oauth/approve`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ request, password })
  });
}

async function token(params: Record<string, string>) {
  return fetch(`${base}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params)
  });
}

describe('end to end: OAuth sign-in and MCP calls', () => {
  it('answers unauthenticated MCP calls with 401 and a resource_metadata pointer', async () => {
    const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain(`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`);
  });

  it('serves protected resource and authorization server metadata', async () => {
    const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
    expect(prm.resource).toBe(`${base}/mcp`);
    expect(prm.authorization_servers[0]).toMatch(new RegExp(`^${base}/?$`));
    const as = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    expect(as.registration_endpoint).toBe(`${base}/register`);
    expect(as.code_challenge_methods_supported).toContain('S256');
  });

  it('refuses to register redirect URIs outside the allowlist', async () => {
    const res = await register(['https://evil.example/callback']);
    expect(res.status).toBe(400);
  });

  it('runs the full flow: register, sign in, token, tools, refresh', async () => {
    const reg = await register();
    expect(reg.status).toBe(201);
    const client = await reg.json();
    const { verifier, challenge } = pkce();

    const wrong = await signIn(client.client_id, challenge, 'wrong password');
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).toContain('Wrong password');

    const ok = await signIn(client.client_id, challenge);
    expect(ok.status).toBe(302);
    const location = new URL(ok.headers.get('location')!);
    expect(location.origin + location.pathname).toBe(CALLBACK);
    expect(location.searchParams.get('state')).toBe('xyz');
    const code = location.searchParams.get('code')!;

    const badVerifier = await token({ grant_type: 'authorization_code', client_id: client.client_id, code, code_verifier: 'nope'.repeat(11), redirect_uri: CALLBACK });
    expect(badVerifier.status).toBe(400);

    const tokRes = await token({ grant_type: 'authorization_code', client_id: client.client_id, code, code_verifier: verifier, redirect_uri: CALLBACK, resource: `${base}/mcp` });
    expect(tokRes.status).toBe(200);
    const tokens = await tokRes.json();
    expect(tokens.token_type).toBe('bearer');

    const reuse = await token({ grant_type: 'authorization_code', client_id: client.client_id, code, code_verifier: verifier, redirect_uri: CALLBACK });
    expect(reuse.status).toBe(400);

    const mcp = new Client({ name: 'test', version: '1.0.0' });
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${tokens.access_token}` } }
      })
    );
    const { tools } = await mcp.listTools();
    expect(tools.map(t => t.name).sort()).toEqual(
      ['get_thread', 'get_ticket', 'list_agents', 'list_departments', 'list_tickets', 'my_tickets', 'search_tickets', 'whoami']
    );
    expect(tools.every(t => t.annotations?.readOnlyHint === true)).toBe(true);

    const result: any = await mcp.callTool({ name: 'my_tickets', arguments: {} });
    const data = JSON.parse(result.content[0].text);
    expect(data.tickets.map((t: any) => t.ticketNumber)).toEqual(['101']);
    expect(data.hiddenClosed).toBe(1);
    const ticketsCall = zoho.calls.find(c => c.url.pathname === '/api/v1/tickets')!;
    expect(ticketsCall.url.searchParams.get('assignee')).toBe('42');

    const err: any = await mcp.callTool({ name: 'search_tickets', arguments: {} });
    expect(err.isError).toBe(true);
    await mcp.close();

    const refreshed = await token({ grant_type: 'refresh_token', client_id: client.client_id, refresh_token: tokens.refresh_token });
    expect(refreshed.status).toBe(200);
    const again = await token({ grant_type: 'refresh_token', client_id: client.client_id, refresh_token: tokens.refresh_token });
    expect(again.status).toBe(400); // rotated
  });

  it('rejects a forged access token', async () => {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer access.e30.AAAA' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    });
    expect(res.status).toBe(401);
  });
});
