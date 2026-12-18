import { loadConfig } from './config.js';
import { createApp } from './app.js';

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(`Configuration error: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
}

const { app } = createApp(config);
app.listen(config.port, () => {
  console.log(`Zoho Desk MCP server listening on port ${config.port}`);
  console.log(`MCP endpoint for Claude: ${config.mcpUrl.href}`);
  console.log(`Zoho Desk API: ${config.zoho.deskBaseUrl} (org ${config.zoho.orgId})`);
});
