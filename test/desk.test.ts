import { describe, it, expect } from 'vitest';
import { ZohoDeskClient } from '../src/zoho/client.js';
import { DeskApi, htmlToText, toZohoTime } from '../src/zoho/desk.js';
import { deskUrlFromAccountsUrl } from '../src/config.js';
import { zohoConfig, fakeZoho, json } from './helpers.js';

const ticket = {
  id: '9001',
  ticketNumber: '101',
  subject: 'Cannot log in',
  status: 'Open',
  statusType: 'Open',
  priority: 'High',
  channel: 'Email',
  assigneeId: '42',
  assignee: { firstName: 'Carla', lastName: 'Ruiz' },
  contact: { firstName: 'Ana', lastName: 'López', email: 'ana@example.com' },
  createdTime: '2026-12-01T10:00:00.000Z',
  webUrl: 'https://desk.zoho.test/support/x/ShowHomePage.do#Cases/dv/9001',
  description: '<p>Hello<br>it fails</p>'
};

function desk(routes: Parameters<typeof fakeZoho>[0]) {
  const z = fakeZoho(routes);
  return { z, desk: new DeskApi(new ZohoDeskClient(zohoConfig, z.fetch)) };
}

describe('DeskApi', () => {
  it('resolves assignee "me" through /myinfo and caps the page size', async () => {
    const { z, desk: d } = desk({
      'GET /api/v1/myinfo': () => json({ id: '42', firstName: 'Carla', lastName: 'Ruiz', emailId: 'c@x.test' }),
      'GET /api/v1/tickets': () => json({ data: [ticket] })
    });
    const res = await d.listTickets({ assignee: 'me', status: 'Open', limit: 500 });
    const call = z.calls.find(c => c.url.pathname === '/api/v1/tickets')!;
    expect(call.url.searchParams.get('assignee')).toBe('42');
    expect(call.url.searchParams.get('status')).toBe('Open');
    expect(call.url.searchParams.get('limit')).toBe('50');
    expect(call.url.searchParams.get('include')).toBe('contacts,assignee,departments');
    expect(res.tickets[0]).toMatchObject({ id: '9001', assignee: 'Carla Ruiz', contact: 'Ana López', contactEmail: 'ana@example.com' });
  });

  it('maps unassigned and returns nextFrom when the page is full', async () => {
    const { z, desk: d } = desk({ 'GET /api/v1/tickets': () => json({ data: [ticket, ticket] }) });
    const res = await d.listTickets({ assignee: 'unassigned', limit: 2 });
    expect(z.calls.at(-1)!.url.searchParams.get('assignee')).toBe('Unassigned');
    expect(res.nextFrom).toBe(2);
  });

  it('treats an empty list (204) as no tickets', async () => {
    const { desk: d } = desk({ 'GET /api/v1/tickets': () => new Response(null, { status: 204 }) });
    await expect(d.listTickets({})).resolves.toMatchObject({ tickets: [], returned: 0 });
  });

  it('builds search params, including date ranges', async () => {
    const { z, desk: d } = desk({ 'GET /api/v1/tickets/search': () => json({ data: [ticket], count: 1 }) });
    const res = await d.searchTickets({ query: 'refund*', createdFrom: '2026-12-01', createdTo: '2026-12-10', sortBy: 'createdTime' });
    const q = z.calls.at(-1)!.url.searchParams;
    expect(q.get('_all')).toBe('refund*');
    expect(q.get('createdTimeRange')).toBe('2026-12-01T00:00:00.000Z,2026-12-10T00:00:00.000Z');
    expect(q.get('sortBy')).toBe('createdTime');
    expect(res.totalMatches).toBe(1);
  });

  it('refuses a search with no criteria', async () => {
    const { desk: d } = desk({});
    await expect(d.searchTickets({ limit: 5 })).rejects.toThrow(/at least one search criterion/);
  });

  it('gets a ticket with threads (newest in full) and comments', async () => {
    const { z, desk: d } = desk({
      'GET /api/v1/tickets/9001': () => json(ticket),
      'GET /api/v1/tickets/9001/threads': () =>
        json({ data: [
          { id: 't2', direction: 'out', author: { name: 'Carla' }, summary: 'We are looking', createdTime: '2026-12-02' },
          { id: 't1', direction: 'in', author: { name: 'Ana' }, summary: 'Cannot log in', createdTime: '2026-12-01' }
        ] }),
      'GET /api/v1/tickets/9001/threads/t2': () => json({ id: 't2', content: '<div>We are <b>looking</b> into it</div>' }),
      'GET /api/v1/tickets/9001/comments': () =>
        json({ data: [{ id: 'c1', commenter: { name: 'Carla' }, content: '<p>Check SSO</p>', isPublic: false }] })
    });
    const res = await d.getTicket('9001', { fullThreads: 1 });
    expect(res.ticket.description).toBe('Hello\nit fails');
    expect(res.threads[0]).toMatchObject({ id: 't2', content: 'We are looking into it' });
    expect(res.threads[1].content).toBeUndefined();
    expect(res.threads[1].summary).toBe('Cannot log in');
    expect(res.comments[0]).toMatchObject({ author: 'Carla', content: 'Check SSO', isPublic: false });
    expect(z.calls.some(c => c.url.pathname === '/api/v1/tickets/9001/threads/t1')).toBe(false);
  });
});

describe('helpers', () => {
  it('converts HTML to text', () => {
    expect(htmlToText('<p>a&amp;b</p><p>c&nbsp;d</p><script>x()</script>')).toBe('a&b\nc d');
  });
  it('formats Zoho search times', () => {
    expect(toZohoTime('2026-12-01')).toBe('2026-12-01T00:00:00.000Z');
    expect(() => toZohoTime('nope')).toThrow();
  });
  it('derives the Desk URL from the accounts URL', () => {
    expect(deskUrlFromAccountsUrl('https://accounts.zoho.com')).toBe('https://desk.zoho.com');
    expect(deskUrlFromAccountsUrl('https://accounts.zoho.eu')).toBe('https://desk.zoho.eu');
    expect(deskUrlFromAccountsUrl('https://accounts.zohocloud.ca')).toBe('https://desk.zohocloud.ca');
  });
});
