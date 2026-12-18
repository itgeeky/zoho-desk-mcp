import type { ZohoDeskClient } from './client.js';

/**
 * Read-only Zoho Desk operations used by the MCP tools. Results are trimmed
 * to the fields that help Claude answer questions, to keep responses small.
 */

type Json = Record<string, any>;

export interface ListTicketsParams {
  status?: string;
  /** "me", "unassigned", or one or more agent ids (comma-separated) */
  assignee?: string;
  departmentIds?: string;
  priority?: string;
  channel?: string;
  viewId?: string;
  sortBy?: string;
  receivedInDays?: 15 | 30 | 90;
  from?: number;
  limit?: number;
}

export interface SearchTicketsParams {
  query?: string;
  subject?: string;
  ticketNumber?: string;
  status?: string;
  priority?: string;
  assigneeId?: string;
  departmentId?: string;
  contactName?: string;
  email?: string;
  accountName?: string;
  tag?: string;
  createdFrom?: string;
  createdTo?: string;
  modifiedFrom?: string;
  modifiedTo?: string;
  sortBy?: 'relevance' | 'modifiedTime' | 'createdTime' | 'customerResponseTime';
  from?: number;
  limit?: number;
}

export const MAX_PAGE = 50;

export function clampLimit(limit: number | undefined, fallback = 25): number {
  const n = Math.floor(limit ?? fallback);
  return Math.min(Math.max(n, 1), MAX_PAGE);
}

export function htmlToText(html: string | undefined | null): string {
  if (!html) return '';
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}… [truncated, ${text.length - max} more characters]` : text;
}

function personName(p: Json | undefined | null): string | undefined {
  if (!p) return undefined;
  const name = [p.firstName, p.lastName].filter(Boolean).join(' ') || p.name;
  return name || undefined;
}

function compact<T extends Json>(obj: T): T {
  for (const key of Object.keys(obj)) {
    const v = obj[key];
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)) delete obj[key];
  }
  return obj;
}

export function summarizeTicket(t: Json): Json {
  return compact({
    id: t.id,
    ticketNumber: t.ticketNumber,
    subject: t.subject,
    status: t.status,
    statusType: t.statusType,
    priority: t.priority,
    channel: t.channel,
    category: t.category,
    department: t.department?.name ?? undefined,
    departmentId: t.departmentId,
    assignee: personName(t.assignee) ?? (t.assigneeId ? undefined : 'Unassigned'),
    assigneeId: t.assigneeId,
    contact: personName(t.contact),
    contactEmail: t.contact?.email ?? t.email,
    account: t.contact?.account?.accountName,
    createdTime: t.createdTime,
    modifiedTime: t.modifiedTime,
    dueDate: t.dueDate,
    responseDueDate: t.responseDueDate,
    customerResponseTime: t.customerResponseTime,
    closedTime: t.closedTime,
    threadCount: t.threadCount,
    commentCount: t.commentCount,
    webUrl: t.webUrl
  });
}

export class DeskApi {
  private myId: string | null = null;

  constructor(private readonly client: ZohoDeskClient) {}

  async getMyInfo(): Promise<Json> {
    const me = (await this.client.get<Json>('/myinfo')) ?? {};
    if (me.id) this.myId = String(me.id);
    return compact({
      id: me.id,
      name: personName(me),
      email: me.emailId,
      status: me.status
    });
  }

  async getMyAgentId(): Promise<string> {
    if (this.myId) return this.myId;
    const me = await this.getMyInfo();
    if (!me.id) throw new Error('Zoho did not return the agent id for this account (GET /myinfo).');
    return String(me.id);
  }

  private async resolveAssignee(assignee: string | undefined): Promise<string | undefined> {
    if (!assignee) return undefined;
    const a = assignee.trim();
    if (a.toLowerCase() === 'me') return this.getMyAgentId();
    if (a.toLowerCase() === 'unassigned') return 'Unassigned';
    return a;
  }

  async listTickets(p: ListTicketsParams): Promise<Json> {
    const limit = clampLimit(p.limit);
    const from = Math.max(p.from ?? 0, 0);
    const res = await this.client.get<Json>('/tickets', {
      from,
      limit,
      status: p.status,
      assignee: await this.resolveAssignee(p.assignee),
      departmentIds: p.departmentIds,
      priority: p.priority,
      channel: p.channel,
      viewId: p.viewId,
      sortBy: p.sortBy,
      receivedInDays: p.receivedInDays,
      include: 'contacts,assignee,departments'
    });
    const data: Json[] = res?.data ?? [];
    return {
      tickets: data.map(summarizeTicket),
      from,
      limit,
      returned: data.length,
      nextFrom: data.length === limit ? from + limit : undefined
    };
  }

  async searchTickets(p: SearchTicketsParams): Promise<Json> {
    const limit = clampLimit(p.limit);
    const from = Math.max(p.from ?? 0, 0);
    const range = (a?: string, b?: string) => {
      if (!a && !b) return undefined;
      const start = a ? toZohoTime(a) : '1970-01-01T00:00:00.000Z';
      const end = b ? toZohoTime(b) : toZohoTime(new Date().toISOString());
      return `${start},${end}`;
    };
    const query = {
      from,
      limit,
      _all: p.query,
      subject: p.subject,
      ticketNumber: p.ticketNumber,
      status: p.status,
      priority: p.priority,
      assigneeId: await this.resolveAssignee(p.assigneeId),
      departmentId: p.departmentId,
      contactName: p.contactName,
      email: p.email,
      accountName: p.accountName,
      tag: p.tag,
      createdTimeRange: range(p.createdFrom, p.createdTo),
      modifiedTimeRange: range(p.modifiedFrom, p.modifiedTo),
      sortBy: p.sortBy
    };
    const hasCriteria = Object.entries(query).some(
      ([k, v]) => !['from', 'limit', 'sortBy'].includes(k) && v !== undefined && v !== ''
    );
    if (!hasCriteria) {
      throw new Error('Give at least one search criterion (query, subject, status, assigneeId, dates, …). To browse without criteria, use list_tickets.');
    }
    const res = await this.client.get<Json>('/tickets/search', query);
    const data: Json[] = res?.data ?? [];
    return {
      tickets: data.map(summarizeTicket),
      totalMatches: res?.count,
      from,
      limit,
      returned: data.length,
      nextFrom: data.length === limit ? from + limit : undefined
    };
  }

  async getTicket(
    ticketId: string,
    opts: { threadLimit?: number; fullThreads?: number; commentLimit?: number } = {}
  ): Promise<Json> {
    const id = encodeURIComponent(ticketId);
    const threadLimit = clampLimit(opts.threadLimit, 20);
    const commentLimit = clampLimit(opts.commentLimit, 20);
    const fullThreads = Math.min(Math.max(opts.fullThreads ?? 3, 0), 10);

    const [ticket, threadsRes, commentsRes] = await Promise.all([
      this.client.get<Json>(`/tickets/${id}`, { include: 'contacts,assignee,departments' }),
      this.client.get<Json>(`/tickets/${id}/threads`, { from: 0, limit: threadLimit }),
      this.client.get<Json>(`/tickets/${id}/comments`, { from: 0, limit: commentLimit, sortBy: '-commentedTime' })
    ]);
    if (!ticket) throw new Error(`Ticket ${ticketId} not found`);

    const threads: Json[] = threadsRes?.data ?? [];
    // Threads come newest first. Fetch the full body of the newest few.
    const detailIds = threads.slice(0, fullThreads).map(t => String(t.id));
    const details = await Promise.all(
      detailIds.map(tid => this.client.get<Json>(`/tickets/${id}/threads/${encodeURIComponent(tid)}`))
    );
    const detailById = new Map<string, Json>();
    details.forEach((d, i) => d && detailById.set(detailIds[i]!, d));

    const comments: Json[] = commentsRes?.data ?? [];

    return {
      ticket: compact({
        ...summarizeTicket(ticket),
        description: truncate(htmlToText(ticket.description), 4000),
        customFields: ticket.cf && Object.keys(ticket.cf).length ? ticket.cf : undefined
      }),
      threads: threads.map(t => {
        const d = detailById.get(String(t.id));
        const body = d ? (d.plainText ? String(d.plainText) : htmlToText(d.content)) : undefined;
        return compact({
          id: t.id,
          direction: t.direction,
          channel: t.channel,
          author: t.author?.name ?? personName(t.author),
          authorEmail: t.author?.email,
          from: t.fromEmailAddress,
          to: t.to,
          createdTime: t.createdTime,
          visibility: t.visibility,
          hasAttachments: t.hasAttach,
          summary: t.summary,
          content: body !== undefined ? truncate(body, 6000) : undefined
        });
      }),
      comments: comments.map(c =>
        compact({
          id: c.id,
          author: c.commenter?.name ?? personName(c.commenter),
          commentedTime: c.commentedTime,
          isPublic: c.isPublic,
          content: truncate(htmlToText(c.content), 3000)
        })
      ),
      note:
        threads.length === threadLimit || comments.length === commentLimit
          ? 'More threads or comments may exist; raise threadLimit/commentLimit (max 50) to see more.'
          : undefined
    };
  }

  async getThread(ticketId: string, threadId: string): Promise<Json> {
    const d = await this.client.get<Json>(
      `/tickets/${encodeURIComponent(ticketId)}/threads/${encodeURIComponent(threadId)}`
    );
    if (!d) throw new Error(`Thread ${threadId} not found on ticket ${ticketId}`);
    return compact({
      id: d.id,
      direction: d.direction,
      channel: d.channel,
      author: d.author?.name ?? personName(d.author),
      from: d.fromEmailAddress,
      to: d.to,
      cc: d.cc,
      createdTime: d.createdTime,
      visibility: d.visibility,
      attachments: Array.isArray(d.attachments) ? d.attachments.map((a: Json) => a.name) : undefined,
      content: truncate(d.plainText ? String(d.plainText) : htmlToText(d.content), 20000)
    });
  }

  async listDepartments(): Promise<Json> {
    const res = await this.client.get<Json>('/departments', { isEnabled: true, from: 0, limit: 100 });
    return { departments: (res?.data ?? []).map((d: Json) => compact({ id: d.id, name: d.name })) };
  }

  async listAgents(search?: string): Promise<Json> {
    const res = await this.client.get<Json>('/agents', {
      status: 'ACTIVE',
      from: 0,
      limit: 100,
      searchStr: search
    });
    return {
      agents: (res?.data ?? []).map((a: Json) => compact({ id: a.id, name: personName(a), email: a.emailId }))
    };
  }
}

/** Zoho search wants yyyy-MM-ddTHH:mm:ss.SSSZ. Accepts a date or ISO timestamp. */
export function toZohoTime(input: string): string {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(input) ? new Date(`${input}T00:00:00.000Z`) : new Date(input);
  if (Number.isNaN(d.getTime())) throw new Error(`Invalid date: ${input}`);
  return d.toISOString();
}
