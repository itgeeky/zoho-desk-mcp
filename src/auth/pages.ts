function esc(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function loginPage(opts: { request: string; clientName: string; redirectHost: string; error?: string }): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect Zoho Desk</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; max-width: 420px; margin: 10vh auto; padding: 0 20px; color: #1f2328; }
  h1 { font-size: 1.3rem; }
  p { line-height: 1.45; }
  .host { font-weight: 600; }
  label { display: block; margin: 1.2rem 0 .4rem; }
  input[type=password] { width: 100%; padding: .6rem; font-size: 1rem; box-sizing: border-box; }
  button { margin-top: 1rem; padding: .6rem 1.2rem; font-size: 1rem; }
  .error { color: #b42318; }
  .muted { color: #57606a; font-size: .9rem; }
</style>
</head>
<body>
<h1>Connect your Zoho Desk connector</h1>
<p><strong>${esc(opts.clientName)}</strong> wants read-only access to your Zoho Desk tickets through this server.</p>
<p>After you sign in you will be sent back to <span class="host">${esc(opts.redirectHost)}</span>. Only continue if you started this from Claude.</p>
${opts.error ? `<p class="error">${esc(opts.error)}</p>` : ''}
<form method="post" action="/oauth/approve">
  <input type="hidden" name="request" value="${esc(opts.request)}">
  <label for="password">Connector password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
  <button type="submit">Allow access</button>
</form>
<p class="muted">This is the CONNECTOR_PASSWORD you set on your server, not your Zoho password.</p>
</body>
</html>`;
}

/**
 * Security headers for the sign-in page. form-action must also allow the
 * redirect target, because browsers apply it to the redirect that follows the
 * form post.
 */
export function pageHeaders(redirectUri: string): Record<string, string> {
  const origin = new URL(redirectUri).origin;
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${origin}; frame-ancestors 'none'; base-uri 'none'`
  };
}
