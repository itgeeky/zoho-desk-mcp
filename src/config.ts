/**
 * All configuration comes from environment variables. Secrets are never read
 * from files, query strings or request bodies.
 */

export interface Config {
  port: number;
  /** Public base URL of this server, e.g. https://zoho-desk-mcp.onrender.com */
  publicUrl: URL;
  /** Full MCP endpoint URL (publicUrl + /mcp). This is what you paste into Claude. */
  mcpUrl: URL;
  /** Passphrase you type on this server's own sign-in page when Claude connects. */
  connectorPassword: string;
  /** Secret used to sign OAuth codes and tokens issued by this server. */
  signingSecret: string;
  /** Redirect URIs that OAuth clients may register (Claude's callback + loopback). */
  allowedRedirectUris: string[];
  /** Lifetime of access tokens this server issues to Claude, in seconds. */
  accessTokenTtl: number;
  /** Lifetime of refresh tokens this server issues to Claude, in seconds. */
  refreshTokenTtl: number;
  zoho: ZohoConfig;
}

export interface ZohoConfig {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  orgId: string;
  /** Accounts server for your data center, e.g. https://accounts.zoho.com */
  accountsUrl: string;
  /** Desk API base for your data center, e.g. https://desk.zoho.com */
  deskBaseUrl: string;
}

export const DEFAULT_REDIRECT_URIS = [
  'https://claude.ai/api/mcp/auth_callback',
  'http://localhost/callback',
  'http://127.0.0.1/callback'
];

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

function stripSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/** accounts.zoho.eu -> desk.zoho.eu, accounts.zohocloud.ca -> desk.zohocloud.ca */
export function deskUrlFromAccountsUrl(accountsUrl: string): string {
  const u = new URL(accountsUrl);
  return `${u.protocol}//${u.host.replace(/^accounts\./, 'desk.')}`;
}

export function loadZohoConfig(env: NodeJS.ProcessEnv = process.env): ZohoConfig {
  const accountsUrl = stripSlash(env.ZOHO_ACCOUNTS_URL?.trim() || 'https://accounts.zoho.com');
  return {
    clientId: required(env, 'ZOHO_CLIENT_ID'),
    clientSecret: required(env, 'ZOHO_CLIENT_SECRET'),
    refreshToken: required(env, 'ZOHO_REFRESH_TOKEN'),
    orgId: required(env, 'ZOHO_ORG_ID'),
    accountsUrl,
    deskBaseUrl: stripSlash(env.ZOHO_DESK_BASE_URL?.trim() || deskUrlFromAccountsUrl(accountsUrl))
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT || 3000);

  // Render sets RENDER_EXTERNAL_URL (full https URL) on web services.
  // Railway sets RAILWAY_PUBLIC_DOMAIN when the service has a public domain.
  const rawPublic =
    env.PUBLIC_URL?.trim() ||
    env.RENDER_EXTERNAL_URL?.trim() ||
    (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${port}`);
  const publicUrl = new URL(stripSlash(rawPublic));
  const mcpUrl = new URL('/mcp', publicUrl);

  const connectorPassword = required(env, 'CONNECTOR_PASSWORD');
  if (connectorPassword.length < 12) {
    throw new Error('CONNECTOR_PASSWORD must be at least 12 characters');
  }
  const signingSecret = required(env, 'SIGNING_SECRET');
  if (signingSecret.length < 32) {
    throw new Error('SIGNING_SECRET must be at least 32 characters (use: openssl rand -hex 32)');
  }

  const allowedRedirectUris = env.ALLOWED_REDIRECT_URIS
    ? env.ALLOWED_REDIRECT_URIS.split(',').map(s => s.trim()).filter(Boolean)
    : DEFAULT_REDIRECT_URIS;

  return {
    port,
    publicUrl,
    mcpUrl,
    connectorPassword,
    signingSecret,
    allowedRedirectUris,
    accessTokenTtl: Number(env.ACCESS_TOKEN_TTL_SECONDS || 3600),
    refreshTokenTtl: Number(env.REFRESH_TOKEN_TTL_SECONDS || 60 * 60 * 24 * 30),
    zoho: loadZohoConfig(env)
  };
}
