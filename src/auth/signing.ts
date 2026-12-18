import { createHmac, timingSafeEqual, randomBytes, createHash } from 'node:crypto';

/**
 * Small HMAC-signed token format: <kind>.<base64url(json)>.<base64url(mac)>.
 * Each kind uses its own derived key, so a token of one kind can never be
 * accepted as another. Everything is stateless: the server survives restarts
 * and redeploys without losing registered clients or signed-in sessions.
 * Rotating SIGNING_SECRET invalidates everything at once.
 */
export class Signer {
  constructor(private readonly secret: string) {}

  private key(kind: string): Buffer {
    return createHmac('sha256', this.secret).update(`zoho-desk-mcp:${kind}`).digest();
  }

  mac(kind: string, data: string): string {
    return createHmac('sha256', this.key(kind)).update(data).digest('base64url');
  }

  sign(kind: string, payload: Record<string, unknown>): string {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${kind}.${body}.${this.mac(kind, `${kind}.${body}`)}`;
  }

  /** Returns the payload if the signature is valid and `exp` (seconds) has not passed. */
  verify<T extends Record<string, unknown>>(kind: string, token: string, nowSeconds = Math.floor(Date.now() / 1000)): T | null {
    if (typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== kind) return null;
    const expected = Buffer.from(this.mac(kind, `${parts[0]}.${parts[1]}`));
    const given = Buffer.from(parts[2]!);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    let payload: T;
    try {
      payload = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (typeof payload.exp === 'number' && payload.exp < nowSeconds) return null;
    return payload;
  }
}

export function randomId(): string {
  return randomBytes(16).toString('base64url');
}

/** Constant-time string comparison (via SHA-256 so lengths don't leak). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}
