import express, { type Express, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import type { Config } from './config.js';
import { SingleUserOAuthProvider } from './auth/provider.js';
import { pageHeaders } from './auth/pages.js';
import { ZohoDeskClient, type FetchLike } from './zoho/client.js';
import { DeskApi } from './zoho/desk.js';
import { registerTools } from './tools.js';

export const SERVER_NAME = 'zoho-desk';
export const SERVER_VERSION = '0.1.0';

export function createMcpServer(desk: DeskApi): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        'Read-only access to Zoho Desk tickets. Use my_tickets for the connected agent\'s own queue, search_tickets to find tickets by text, number, contact or dates, list_tickets to browse with filters, and get_ticket for a ticket\'s full conversation. Ticket ids (long numbers) differ from ticket numbers (shown in the Desk UI).'
    }
  );
  registerTools(server, desk);
  return server;
}

export function createApp(config: Config, deps: { fetch?: FetchLike } = {}): { app: Express; provider: SingleUserOAuthProvider } {
  const app = express();
  app.set('trust proxy', 1); // Render, Railway and most hosts sit behind one proxy
  app.disable('x-powered-by');

  const zoho = new ZohoDeskClient(config.zoho, deps.fetch);
  const desk = new DeskApi(zoho); // shared so the token cache is reused across requests

  const provider = new SingleUserOAuthProvider({
    signingSecret: config.signingSecret,
    connectorPassword: config.connectorPassword,
    allowedRedirectUris: config.allowedRedirectUris,
    resource: config.mcpUrl,
    accessTokenTtl: config.accessTokenTtl,
    refreshTokenTtl: config.refreshTokenTtl
  });

  app.get('/', (_req, res) => {
    res.json({ name: SERVER_NAME, version: SERVER_VERSION, mcp: config.mcpUrl.href });
  });
  app.get('/healthz', (_req, res) => {
    res.json({ ok: true });
  });

  // OAuth: /.well-known metadata, /register, /authorize, /token, /revoke
  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl: config.publicUrl,
      resourceServerUrl: config.mcpUrl,
      scopesSupported: ['desk.read'],
      resourceName: 'Zoho Desk (read-only)'
    })
  );

  // Sign-in form posted from the /authorize page.
  app.post(
    '/oauth/approve',
    rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false }),
    express.urlencoded({ extended: false, limit: '20kb' }),
    (req: Request, res: Response) => {
      const result = provider.approve(String(req.body?.request ?? ''), String(req.body?.password ?? ''));
      if ('redirect' in result) {
        res.redirect(302, result.redirect);
        return;
      }
      if (result.html && result.redirectUri) {
        res.status(result.status).set(pageHeaders(result.redirectUri)).send(result.html);
        return;
      }
      res.status(result.status).type('text/plain').send(result.error);
    }
  );

  const bearer = requireBearerAuth({
    verifier: provider,
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(config.mcpUrl),
    expectedResource: config.mcpUrl
  });

  // Stateless streamable HTTP: a fresh server + transport per request.
  app.post('/mcp', bearer, express.json({ limit: '1mb' }), async (req: Request, res: Response) => {
    const server = createMcpServer(desk);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error('MCP request failed:', err instanceof Error ? err.message : err);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
      }
    }
  });

  const methodNotAllowed = (_req: Request, res: Response) => {
    res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
  };
  app.get('/mcp', bearer, methodNotAllowed);
  app.delete('/mcp', bearer, methodNotAllowed);

  return { app, provider };
}
