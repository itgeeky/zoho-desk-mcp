#!/usr/bin/env node
/**
 * Run this on your own computer, once, to turn the short-lived code from
 * Zoho's Self Client into a long-lived refresh token, and to look up your
 * Zoho Desk organization id.
 *
 *   ZOHO_CLIENT_ID=... ZOHO_CLIENT_SECRET=... \
 *   ZOHO_ACCOUNTS_URL=https://accounts.zoho.com \
 *   node scripts/exchange-code.mjs <code>
 *
 * The refresh token is printed to your terminal only. Paste it into your
 * host's environment variables (ZOHO_REFRESH_TOKEN), nowhere else.
 */
const code = process.argv[2];
const clientId = process.env.ZOHO_CLIENT_ID;
const clientSecret = process.env.ZOHO_CLIENT_SECRET;
const accountsUrl = (process.env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.com').replace(/\/+$/, '');
const deskUrl = (process.env.ZOHO_DESK_BASE_URL || accountsUrl.replace('://accounts.', '://desk.')).replace(/\/+$/, '');

if (!code || !clientId || !clientSecret) {
  console.error('Usage: ZOHO_CLIENT_ID=... ZOHO_CLIENT_SECRET=... [ZOHO_ACCOUNTS_URL=...] node scripts/exchange-code.mjs <code>');
  process.exit(1);
}

const res = await fetch(`${accountsUrl}/oauth/v2/token`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret, code })
});
const tokens = await res.json().catch(() => ({}));
if (!tokens.refresh_token) {
  console.error(`Zoho did not return a refresh token (${tokens.error || `HTTP ${res.status}`}).`);
  console.error('Common causes: the code expired (generate a new one), the code was already used, or ZOHO_ACCOUNTS_URL is not your data center.');
  process.exit(1);
}

console.log('\nZOHO_REFRESH_TOKEN (keep it secret; put it only in your host\'s variables):\n');
console.log(tokens.refresh_token);
console.log(`\nScopes granted: ${tokens.scope || '(not reported)'}`);
console.log(`API domain reported by Zoho: ${tokens.api_domain || '(not reported)'}`);

const orgs = await fetch(`${deskUrl}/api/v1/organizations`, {
  headers: { Authorization: `Zoho-oauthtoken ${tokens.access_token}` }
});
if (orgs.ok) {
  const body = await orgs.json();
  console.log(`\nZoho Desk organizations at ${deskUrl} (use the id as ZOHO_ORG_ID):`);
  for (const o of body.data || []) console.log(`  ${o.id}  ${o.companyName || o.portalName || ''}`);
} else {
  console.log(`\nCould not list organizations at ${deskUrl} (HTTP ${orgs.status}). Find the id in Zoho Desk under Setup > Developer Space > API.`);
}
