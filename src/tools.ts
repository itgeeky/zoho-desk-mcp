import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { DeskApi } from './zoho/desk.js';
import { ZohoApiError } from './zoho/client.js';

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

function ok(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}

function fail(err: unknown) {
  const message =
    err instanceof ZohoApiError
      ? err.message + (err.retryAfterSeconds ? ` Retry after ${err.retryAfterSeconds}s.` : '')
      : err instanceof Error
        ? err.message
        : String(err);
  return { content: [{ type: 'text' as const, text: message }], isError: true };
}

async function run(fn: () => Promise<unknown>) {
  try {
    return ok(await fn());
  } catch (err) {
    return fail(err);
  }
}

const page = {
  from: z.number().int().min(0).optional().describe('Index to start from (0-based). Use nextFrom from the previous page.'),
  limit: z.number().int().min(1).max(50).optional().describe('How many tickets to return (1-50, default 25).')
};

/** Registers the read-only Zoho Desk tools on an MCP server. */
export function registerTools(server: McpServer, desk: DeskApi): void {
  server.registerTool(
    'list_tickets',
    {
      title: 'List tickets',
      description:
        'List Zoho Desk tickets with optional filters. Use assignee "me" for tickets assigned to the connected account, "unassigned", or agent ids. Status values are your help desk\'s status names (e.g. Open, On Hold, Escalated, Closed), comma-separated for several.',
      inputSchema: {
        status: z.string().optional().describe('Status name(s), comma-separated, e.g. "Open,On Hold".'),
        assignee: z.string().optional().describe('"me", "unassigned", or agent id(s) comma-separated.'),
        departmentIds: z.string().optional().describe('Department id(s), comma-separated. See list_departments.'),
        priority: z.string().optional().describe('Priority name(s), comma-separated, e.g. "High,Urgent".'),
        channel: z.string().optional().describe('Channel(s), comma-separated, e.g. "Email,Web".'),
        viewId: z.string().optional().describe('Id of a saved Zoho Desk view to apply.'),
        sortBy: z
          .enum(['createdTime', '-createdTime', 'ticketNumber', '-ticketNumber', 'responseDueDate', '-responseDueDate', 'customerResponseTime', '-customerResponseTime'])
          .optional()
          .describe('Sort field; prefix with - for descending. Default is Zoho\'s order.'),
        receivedInDays: z.union([z.literal(15), z.literal(30), z.literal(90)]).optional().describe('Only tickets with customer activity in the last 15, 30 or 90 days.'),
        ...page
      },
      annotations: { title: 'List tickets', ...READ_ONLY }
    },
    async args => run(() => desk.listTickets(args))
  );

  server.registerTool(
    'search_tickets',
    {
      title: 'Search tickets',
      description:
        'Search Zoho Desk tickets by text and fields. "query" searches across the whole ticket. Append * to a value for a wildcard match (e.g. subject "refund*"). Dates accept YYYY-MM-DD or ISO timestamps. At least one criterion is required.',
      inputSchema: {
        query: z.string().optional().describe('Free text searched across all ticket fields.'),
        subject: z.string().optional(),
        ticketNumber: z.string().optional().describe('The ticket number shown in Zoho Desk (not the internal id).'),
        status: z.string().optional().describe('Status name(s), comma-separated.'),
        priority: z.string().optional(),
        assigneeId: z.string().optional().describe('"me" or an agent id.'),
        departmentId: z.string().optional(),
        contactName: z.string().optional(),
        email: z.string().optional().describe('Contact email on the ticket.'),
        accountName: z.string().optional().describe('Customer account (company) name.'),
        tag: z.string().optional(),
        createdFrom: z.string().optional(),
        createdTo: z.string().optional(),
        modifiedFrom: z.string().optional(),
        modifiedTo: z.string().optional(),
        sortBy: z.enum(['relevance', 'modifiedTime', 'createdTime', 'customerResponseTime']).optional(),
        ...page
      },
      annotations: { title: 'Search tickets', ...READ_ONLY }
    },
    async args => run(() => desk.searchTickets(args))
  );

  server.registerTool(
    'get_ticket',
    {
      title: 'Get ticket with conversation',
      description:
        'Get one ticket by its id (the long internal id, not the ticket number) with its conversation threads (emails, replies) and internal comments. The newest few threads include their full text; older ones include a summary. Use get_thread for the full text of any other thread. To look up by ticket number, use search_tickets with ticketNumber first.',
      inputSchema: {
        ticketId: z.string().min(1).describe('Ticket id.'),
        threadLimit: z.number().int().min(1).max(50).optional().describe('Max threads to list (default 20).'),
        fullThreads: z.number().int().min(0).max(10).optional().describe('How many of the newest threads to fetch in full (default 3).'),
        commentLimit: z.number().int().min(1).max(50).optional().describe('Max comments to list (default 20).')
      },
      annotations: { title: 'Get ticket', ...READ_ONLY }
    },
    async ({ ticketId, ...opts }) => run(() => desk.getTicket(ticketId, opts))
  );

  server.registerTool(
    'get_thread',
    {
      title: 'Get one thread',
      description: 'Get the full text of one conversation thread (an email or reply) on a ticket.',
      inputSchema: {
        ticketId: z.string().min(1),
        threadId: z.string().min(1)
      },
      annotations: { title: 'Get thread', ...READ_ONLY }
    },
    async ({ ticketId, threadId }) => run(() => desk.getThread(ticketId, threadId))
  );

  server.registerTool(
    'my_tickets',
    {
      title: 'My tickets',
      description:
        'List tickets assigned to the connected Zoho Desk account. By default hides closed tickets (filtered on this page of results).',
      inputSchema: {
        status: z.string().optional().describe('Status name(s), comma-separated. Overrides openOnly.'),
        openOnly: z.boolean().optional().describe('Hide closed tickets (default true).'),
        sortBy: z
          .enum(['createdTime', '-createdTime', 'responseDueDate', '-responseDueDate', 'customerResponseTime', '-customerResponseTime'])
          .optional(),
        ...page
      },
      annotations: { title: 'My tickets', ...READ_ONLY }
    },
    async ({ status, openOnly, sortBy, from, limit }) =>
      run(async () => {
        const result = await desk.listTickets({ assignee: 'me', status, sortBy: sortBy ?? '-customerResponseTime', from, limit });
        if (!status && openOnly !== false) {
          const before = result.tickets.length;
          result.tickets = result.tickets.filter(
            (t: Record<string, unknown>) => (t.statusType ?? t.status) !== 'Closed'
          );
          result.hiddenClosed = before - result.tickets.length;
        }
        return result;
      })
  );

  server.registerTool(
    'list_departments',
    {
      title: 'List departments',
      description: 'List enabled Zoho Desk departments with their ids, for filtering tickets.',
      inputSchema: {},
      annotations: { title: 'List departments', ...READ_ONLY }
    },
    async () => run(() => desk.listDepartments())
  );

  server.registerTool(
    'list_agents',
    {
      title: 'List agents',
      description: 'List active Zoho Desk agents with their ids, for filtering tickets by assignee.',
      inputSchema: {
        search: z.string().optional().describe('Match on first name, last name or email.')
      },
      annotations: { title: 'List agents', ...READ_ONLY }
    },
    async ({ search }) => run(() => desk.listAgents(search))
  );

  server.registerTool(
    'whoami',
    {
      title: 'Who am I in Zoho Desk',
      description: 'Show which Zoho Desk agent account this connector reads as.',
      inputSchema: {},
      annotations: { title: 'Who am I', ...READ_ONLY }
    },
    async () => run(() => desk.getMyInfo())
  );
}
