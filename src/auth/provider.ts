import type { Response } from 'express';
import type { AuthorizationParams, OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens
} from '@modelcontextprotocol/sdk/shared/auth.js';
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidTargetError,
  InvalidTokenError
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { redirectUriMatches } from '@modelcontextprotocol/sdk/server/auth/handlers/authorize.js';
import { Signer, randomId, safeEqual } from './signing.js';
import { loginPage, pageHeaders } from './pages.js';

/**
 * A tiny, single-user OAuth 2.1 authorization server built into the MCP server.
 *
 * Claude registers itself with Dynamic Client Registration, sends you to this
 * server's sign-in page, and you type CONNECTOR_PASSWORD. Only redirect URIs
 * on the allowlist (Claude's callback and loopback by default) can register,
 * so a stranger with the URL can neither connect without the password nor
 * send the resulting code anywhere else.
 *
 * Clients, codes and tokens are HMAC-signed and stateless, so restarts and
 * redeploys don't disconnect Claude. Authorization codes are single-use within
 * a running process; refresh tokens rotate.
 */

export interface ProviderOptions {
  signingSecret: string;
  connectorPassword: string;
  allowedRedirectUris: string[];
  /** The MCP endpoint URL; tokens are bound to it as their resource. */
  resource: URL;
  accessTokenTtl: number;
  refreshTokenTtl: number;
  now?: () => number; // epoch seconds
}

interface ClientPayload extends Record<string, unknown> {
  r: string[];
  n?: string;
  m: string;
  iat: number;
}

interface AuthRequestPayload extends Record<string, unknown> {
  c: string;
  r: string;
  cc: string;
  s?: string;
  sc: string[];
  exp: number;
}

interface GrantPayload extends Record<string, unknown> {
  c: string;
  sc: string[];
  jti: string;
  exp: number;
  r?: string; // redirect uri (codes only)
  cc?: string; // code challenge (codes only)
}

const CODE_TTL = 5 * 60;
const AUTH_REQUEST_TTL = 10 * 60;

function normalize(url: string): string {
  return url.replace(/#.*$/, '').replace(/\/$/, '');
}

export class SingleUserOAuthProvider implements OAuthServerProvider {
  private readonly signer: Signer;
  private readonly now: () => number;
  /** jti -> expiry (seconds). Used codes, rotated refresh tokens, revoked tokens. */
  private readonly spent = new Map<string, number>();

  constructor(private readonly opts: ProviderOptions) {
    this.signer = new Signer(opts.signingSecret);
    this.now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  }

  // ---------- clients (Dynamic Client Registration, stateless) ----------

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: (clientId: string) => this.getClient(clientId),
      registerClient: client => this.registerClient(client)
    };
  }

  isRedirectAllowed(uri: string): boolean {
    return this.opts.allowedRedirectUris.some(allowed => redirectUriMatches(uri, allowed));
  }

  private clientSecretFor(clientId: string): string {
    return this.signer.mac('client-secret', clientId);
  }

  private registerClient(
    client: Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>
  ): OAuthClientInformationFull {
    const uris = client.redirect_uris ?? [];
    if (uris.length === 0) throw new InvalidClientMetadataError('redirect_uris is required');
    const bad = uris.filter(u => !this.isRedirectAllowed(u));
    if (bad.length) {
      throw new InvalidClientMetadataError(`redirect_uri not allowed on this server: ${bad.join(', ')}`);
    }
    const method = client.token_endpoint_auth_method ?? 'client_secret_post';
    const iat = this.now();
    const clientId = this.signer.sign('client', {
      r: uris,
      n: client.client_name?.slice(0, 100),
      m: method,
      iat
    } satisfies ClientPayload);
    return this.getClient(clientId)!;
  }

  private getClient(clientId: string): OAuthClientInformationFull | undefined {
    const p = this.signer.verify<ClientPayload>('client', clientId);
    if (!p) return undefined;
    // Re-check against the current allowlist, in case it was narrowed.
    const redirectUris = p.r.filter(u => this.isRedirectAllowed(u));
    if (redirectUris.length === 0) return undefined;
    const isPublic = p.m === 'none';
    return {
      client_id: clientId,
      client_id_issued_at: p.iat,
      client_name: p.n,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: p.m,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      ...(isPublic ? {} : { client_secret: this.clientSecretFor(clientId), client_secret_expires_at: 0 })
    };
  }

  // ---------- authorization ----------

  private checkResource(resource?: URL): void {
    if (resource && normalize(resource.href) !== normalize(this.opts.resource.href)) {
      throw new InvalidTargetError(`This server only issues tokens for ${this.opts.resource.href}`);
    }
  }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    this.checkResource(params.resource);
    const request = this.signer.sign('authreq', {
      c: client.client_id,
      r: params.redirectUri,
      cc: params.codeChallenge,
      s: params.state,
      sc: params.scopes ?? [],
      exp: this.now() + AUTH_REQUEST_TTL
    } satisfies AuthRequestPayload);
    res
      .status(200)
      .set(pageHeaders(params.redirectUri))
      .send(
        loginPage({
          request,
          clientName: client.client_name || 'An MCP client',
          redirectHost: new URL(params.redirectUri).host
        })
      );
  }

  /**
   * Handles the sign-in form. Returns either a redirect URL (success) or an
   * HTML page to show (wrong password / expired request).
   */
  approve(requestToken: string, password: string): { redirect: string } | { status: number; html?: string; error: string; redirectUri?: string } {
    const req = this.signer.verify<AuthRequestPayload>('authreq', requestToken, this.now());
    if (!req) return { status: 400, error: 'This sign-in link has expired. Start the connection again from Claude.' };
    const client = this.getClient(req.c);
    if (!client || !client.redirect_uris.some(u => redirectUriMatches(req.r, u))) {
      return { status: 400, error: 'Unknown client. Start the connection again from Claude.' };
    }
    if (!safeEqual(password ?? '', this.opts.connectorPassword)) {
      return {
        status: 401,
        error: 'Wrong password.',
        redirectUri: req.r,
        html: loginPage({
          request: requestToken,
          clientName: client.client_name || 'An MCP client',
          redirectHost: new URL(req.r).host,
          error: 'Wrong password. Try again.'
        })
      };
    }
    const code = this.signer.sign('code', {
      c: req.c,
      r: req.r,
      cc: req.cc,
      sc: req.sc,
      jti: randomId(),
      exp: this.now() + CODE_TTL
    } satisfies GrantPayload);
    const target = new URL(req.r);
    target.searchParams.set('code', code);
    if (req.s !== undefined) target.searchParams.set('state', req.s);
    return { redirect: target.href };
  }

  private readCode(client: OAuthClientInformationFull, code: string): GrantPayload {
    const p = this.signer.verify<GrantPayload>('code', code, this.now());
    if (!p || p.c !== client.client_id) throw new InvalidGrantError('Invalid or expired authorization code');
    if (this.isSpent(p.jti)) throw new InvalidGrantError('Authorization code already used');
    return p;
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    return this.readCode(client, authorizationCode).cc!;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL
  ): Promise<OAuthTokens> {
    const p = this.readCode(client, authorizationCode);
    if (redirectUri !== undefined && redirectUri !== p.r) {
      throw new InvalidGrantError('redirect_uri does not match the authorization request');
    }
    this.checkResource(resource);
    this.spend(p.jti, p.exp);
    return this.issueTokens(client.client_id, p.sc);
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL
  ): Promise<OAuthTokens> {
    const p = this.signer.verify<GrantPayload>('refresh', refreshToken, this.now());
    if (!p || p.c !== client.client_id || this.isSpent(p.jti)) {
      throw new InvalidGrantError('Invalid or expired refresh token');
    }
    this.checkResource(resource);
    const granted = scopes?.length ? scopes.filter(s => p.sc.includes(s)) : p.sc;
    if (scopes?.length && granted.length !== scopes.length) {
      throw new InvalidGrantError('Requested scopes exceed the original grant');
    }
    this.spend(p.jti, p.exp); // rotate
    return this.issueTokens(client.client_id, granted);
  }

  private issueTokens(clientId: string, scopes: string[]): OAuthTokens {
    const now = this.now();
    const access = this.signer.sign('access', {
      c: clientId,
      sc: scopes,
      aud: this.opts.resource.href,
      jti: randomId(),
      exp: now + this.opts.accessTokenTtl
    });
    const refresh = this.signer.sign('refresh', {
      c: clientId,
      sc: scopes,
      jti: randomId(),
      exp: now + this.opts.refreshTokenTtl
    } satisfies GrantPayload);
    return {
      access_token: access,
      token_type: 'bearer',
      expires_in: this.opts.accessTokenTtl,
      refresh_token: refresh,
      ...(scopes.length ? { scope: scopes.join(' ') } : {})
    };
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const p = this.signer.verify<GrantPayload & { aud: string }>('access', token, this.now());
    if (!p || this.isSpent(p.jti)) throw new InvalidTokenError('Invalid or expired access token');
    // The client must still exist under the current secret and allowlist.
    if (!this.getClient(p.c)) throw new InvalidTokenError('Client is no longer registered');
    return { token, clientId: p.c, scopes: p.sc, expiresAt: p.exp, resource: new URL(p.aud) };
  }

  async revokeToken(_client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    for (const kind of ['access', 'refresh']) {
      const p = this.signer.verify<GrantPayload>(kind, request.token, this.now());
      if (p) this.spend(p.jti, p.exp);
    }
  }

  // ---------- single-use bookkeeping (in memory) ----------

  private isSpent(jti: string): boolean {
    return this.spent.has(jti);
  }

  private spend(jti: string, exp: number): void {
    this.spent.set(jti, exp);
    if (this.spent.size > 1000) {
      const now = this.now();
      for (const [k, e] of this.spent) if (e < now) this.spent.delete(k);
    }
  }
}

