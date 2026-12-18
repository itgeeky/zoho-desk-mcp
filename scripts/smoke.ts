/**
 * Checks your Zoho credentials without Claude:
 *   ZOHO_CLIENT_ID=... ZOHO_CLIENT_SECRET=... ZOHO_REFRESH_TOKEN=... ZOHO_ORG_ID=... npm run zoho:smoke
 */
import { loadZohoConfig } from '../src/config.js';
import { ZohoDeskClient } from '../src/zoho/client.js';
import { DeskApi } from '../src/zoho/desk.js';

const desk = new DeskApi(new ZohoDeskClient(loadZohoConfig()));
const me = await desk.getMyInfo();
console.log('Signed in to Zoho Desk as:', me.name, `<${me.email}>`, `(agent id ${me.id})`);
const mine = await desk.listTickets({ assignee: 'me', limit: 5 });
console.log(`Tickets assigned to you (first page): ${mine.returned}`);
for (const t of mine.tickets) console.log(`  #${t.ticketNumber}  [${t.status}]  ${t.subject}`);
const depts = await desk.listDepartments();
console.log(`Departments: ${depts.departments.map((d: { name: string }) => d.name).join(', ')}`);
