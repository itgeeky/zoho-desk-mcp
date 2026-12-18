# Zoho Desk connector for Claude (read-only)

A small remote MCP server that lets Claude read your Zoho Desk tickets. You host it
yourself with your own Zoho API client, then add it in Claude as a custom connector.

It is **read-only**: it only calls Zoho Desk `GET` endpoints and requests only `READ` scopes.

## What Claude can do with it

| Tool | What it does |
|---|---|
| `my_tickets` | Tickets assigned to you (closed ones hidden by default) |
| `list_tickets` | Browse tickets by status, assignee (`me`, `unassigned`, agent ids), department, priority, channel, saved view, sort |
| `search_tickets` | Search by free text, subject, ticket number, contact, email, account, tag, status, assignee, created/modified dates |
| `get_ticket` | One ticket with its conversation threads (newest ones in full) and internal comments |
| `get_thread` | The full text of one email/reply on a ticket |
| `list_departments`, `list_agents` | Ids to filter by |
| `whoami` | Which Zoho Desk agent the connector reads as |

Claude sees exactly what your Zoho Desk agent account can see, because the refresh token belongs to you.

## How it is protected

Claude custom connectors support OAuth or no authentication (a fixed API-key header is only in a limited beta).
So this server includes a tiny **single-user OAuth server**:

1. Claude registers itself automatically (Dynamic Client Registration). Only Claude's callback
   (`https://claude.ai/api/mcp/auth_callback`) and loopback URLs for Claude Code may register.
2. When you click **Connect** in Claude, a page from *your* server asks for `CONNECTOR_PASSWORD`.
3. Claude then gets a 1-hour access token (refreshed automatically, refresh tokens rotate and last 30 days).

Anyone who finds the URL gets a `401` and a password page they can't pass. Tokens are HMAC-signed with
`SIGNING_SECRET`, so redeploys don't disconnect you; change `SIGNING_SECRET` to disconnect everything.
The password form is rate-limited (10 tries per 15 minutes per IP).

Your Zoho secrets live only in environment variables on your host. Nothing is logged or stored on disk.

---

## Setup

You need Node 20+ on your computer for steps 2 and 3 (or run them anywhere you trust).

### 1. Find your Zoho data center

Look at the address when you're in Zoho Desk:

| Desk URL | `ZOHO_ACCOUNTS_URL` |
|---|---|
| desk.zoho.com | `https://accounts.zoho.com` (US, also used by most accounts in Mexico) |
| desk.zoho.eu | `https://accounts.zoho.eu` |
| desk.zoho.in | `https://accounts.zoho.in` |
| desk.zoho.com.au | `https://accounts.zoho.com.au` |
| desk.zoho.jp | `https://accounts.zoho.jp` |
| desk.zohocloud.ca | `https://accounts.zohocloud.ca` |
| desk.zoho.sa | `https://accounts.zoho.sa` |
| desk.zoho.uk | `https://accounts.zoho.uk` |

There is no separate Mexico data center. The Desk API base defaults to the same host with
`accounts.` replaced by `desk.`; set `ZOHO_DESK_BASE_URL` only if yours differs.

### 2. Create a Self Client and generate a code

A **Self Client** is the right client type here: the server talks to Zoho as you, with no browser redirect.

1. Open the Zoho API Console for your data center (for US: https://api-console.zoho.com).
2. **Add Client** → **Self Client** → **Create**.
3. In the **Client Secret** tab, note the Client ID and Client Secret (you'll put them in your host later, not in any chat).
4. In the **Generate Code** tab:
   - Scope (exactly, comma-separated):
     ```
     Desk.tickets.READ,Desk.search.READ,Desk.basic.READ,Desk.contacts.READ
     ```
   - Time duration: 10 minutes.
   - Description: `Claude read-only connector`.
   - Click **Create**, choose **Zoho Desk** and your portal if asked, and copy the code.

### 3. Turn the code into a refresh token and find your org id

On your computer, in this folder, within the code's lifetime:

```bash
npm install
ZOHO_CLIENT_ID='your client id' \
ZOHO_CLIENT_SECRET='your client secret' \
ZOHO_ACCOUNTS_URL='https://accounts.zoho.com' \
npm run zoho:exchange-code -- 'the code from step 2'
```

It prints the **refresh token** and your **Zoho Desk organization id(s)**. A Self Client refresh
token doesn't expire until you revoke it (Zoho Accounts → Security → Connected Apps, or delete the Self Client).
If the org list fails, find the id in Zoho Desk under **Setup → Developer Space → API**.

Optional check, still on your computer:

```bash
ZOHO_CLIENT_ID=... ZOHO_CLIENT_SECRET=... ZOHO_REFRESH_TOKEN=... ZOHO_ORG_ID=... \
ZOHO_ACCOUNTS_URL=https://accounts.zoho.com npm run zoho:smoke
```

It should print your name and your first five tickets.

### 4. Deploy (Railway)

1. Push this folder to a **private** GitHub repo, then in Railway: **New Project → Deploy from GitHub repo**.
   Railway uses the included `Dockerfile` and `railway.json` (health check on `/healthz`).
2. In the service, **Settings → Networking → Generate Domain**. The server reads it from
   `RAILWAY_PUBLIC_DOMAIN`, so you don't need to set `PUBLIC_URL` unless you use a custom domain.
3. In **Variables**, add:

| Variable | Value |
|---|---|
| `ZOHO_CLIENT_ID` | from step 2 |
| `ZOHO_CLIENT_SECRET` | from step 2 |
| `ZOHO_REFRESH_TOKEN` | from step 3 |
| `ZOHO_ORG_ID` | from step 3 |
| `ZOHO_ACCOUNTS_URL` | from step 1 |
| `CONNECTOR_PASSWORD` | a long passphrase you choose (12+ characters) |
| `SIGNING_SECRET` | output of `openssl rand -hex 32` |
| `PUBLIC_URL` | only with a custom domain, e.g. `https://desk-mcp.example.com` |

4. Deploy. Open `https://<your-domain>/` and you should see `{"name":"zoho-desk",...,"mcp":"https://<your-domain>/mcp"}`.
   The deploy log prints the same MCP URL.

Run it as **one instance** (Railway's default). Authorization codes are single-use per process; more
replicas would still work but would weaken that check.

### 4b. Deploy (Render)

1. In Render: **New → Blueprint**, connect this GitHub repo. Render reads the included `render.yaml`
   (Docker build, health check on `/healthz`, one instance).
2. Render asks for the secret variables marked `sync: false`: `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`,
   `ZOHO_REFRESH_TOKEN`, `ZOHO_ORG_ID`, `CONNECTOR_PASSWORD`. Fill them in from the table above.
   `SIGNING_SECRET` is generated for you. Change `ZOHO_ACCOUNTS_URL` in `render.yaml` if you're not on the US data center.
3. **Apply**. The server reads its address from `RENDER_EXTERNAL_URL`, so you don't need `PUBLIC_URL`
   unless you add a custom domain.
4. Open `https://<service>.onrender.com/` to check, then use `https://<service>.onrender.com/mcp` in Claude.

The blueprint uses the **free** plan. Free services sleep after 15 minutes idle and take about a minute
to wake, so Claude's first call after a pause can time out. Switch `plan` to `starter` to avoid that.

**Elsewhere:** any host that runs a Docker image or `npm ci && npm run build && npm start` works
(Fly.io, Cloud Run, a VM). Set the same variables, plus `PUBLIC_URL` with the public `https://` address.

### 5. Add it to Claude

1. In Claude, open **Settings → Connectors** (shown as **Plugins** in some apps) → **Add custom connector**.
   On Team and Enterprise plans, an Owner may need to add it.
2. Name: `Zoho Desk`. URL: `https://<your-domain>/mcp`. Leave the OAuth client ID and secret empty.
3. Click **Connect**. Your server's page opens; enter `CONNECTOR_PASSWORD` and choose **Allow access**.
4. Try: "What tickets are assigned to me in Zoho Desk?"

To disconnect everything at once, change `SIGNING_SECRET` and redeploy.

---

## Notes on the Zoho Desk API

- Every call sends `Authorization: Zoho-oauthtoken <access token>` and the `orgId` header.
- Access tokens last one hour. The server caches one and refreshes it 2 minutes early, with only one
  refresh at a time, because Zoho limits how many access tokens a refresh token can mint in a short window.
- Zoho answers an empty list with `204 No Content`; the tools turn that into an empty result.
- Pages are capped at 50 items. Each tool returns `nextFrom` when there may be more.
- Zoho Desk meters API calls in credits per day (about 1 per single record, 3+ per list) and limits
  concurrent calls by plan. `get_ticket` makes 3 calls plus one per full thread (default 3). A rate-limit
  error is passed back to Claude with Zoho's `Retry-After`.
- Search wildcards: append `*` (e.g. `refund*`). Date filters accept `YYYY-MM-DD` or ISO timestamps (UTC).
- `my_tickets` hides closed tickets by filtering the returned page, so a page can show fewer than `limit`.

Errors like `SCOPE_MISMATCH` mean the refresh token lacks a scope: generate a new code with the scope list above.
`invalid_code` from the token endpoint usually means a wrong data center or an expired/used code.

## Development

```bash
npm install
npm test          # unit tests + an end-to-end OAuth sign-in and MCP call test (Zoho is faked)
npm run build
cp .env.example .env   # fill it in, then:
node --env-file=.env dist/index.js
```

Layout:

```
src/index.ts          entry point
src/app.ts            Express app: OAuth routes, /mcp (streamable HTTP, stateless)
src/config.ts         environment variables
src/auth/             single-user OAuth server (signed, stateless tokens) and sign-in page
src/zoho/client.ts    Zoho token refresh + Desk REST client
src/zoho/desk.ts      read-only Desk operations, trimmed results
src/tools.ts          MCP tool definitions
scripts/              exchange-code (one-time setup), smoke (credential check)
test/                 vitest tests
```

Adding write tools later (reply, change status, assign) would need `Desk.tickets.UPDATE` /
`Desk.tickets.CREATE` scopes and a new refresh token.
