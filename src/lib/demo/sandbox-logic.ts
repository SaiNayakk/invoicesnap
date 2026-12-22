import { createHash, randomBytes } from "crypto";
import type { AuthSession } from "../auth-handlers.ts";
import { addDays, todayIST } from "../dates.ts";
import { computeTotals, supplyType } from "../gst.ts";
import { DEMO_EMAIL_DOMAIN, tenantOf } from "../invoice-state.ts";
import { greetName } from "../messages.ts";
import type { Profile } from "../types.ts";
import { formatCurrency } from "../utils.ts";
import { DEMO_BUSINESS, DEMO_CLIENTS, simulateHistory, type Habit, type SimInvoice } from "./simulate.ts";

export const SANDBOX_TTL_MIN = 45;
export const MAX_ACTIVE = 40;

export interface SimState {
  clients: Record<string, { habit: Habit; terms: number; perMonth: number; key: string }>;
  seed: number;
}

export interface DemoSessionRecord {
  id: string;
  user_id?: string;
  sim?: SimState;
  days_forwarded?: number;
  expires_at?: string;
}

export interface SandboxCleanupDeps {
  listExpiredSessions: (nowPb: string) => Promise<DemoSessionRecord[]>;
  deleteTenant: (tenant: string) => Promise<unknown>;
  deleteUser: (userId: string) => Promise<unknown>;
  deleteSession: (sessionId: string) => Promise<unknown>;
  now?: () => Date;
}

export interface SandboxStore extends SandboxCleanupDeps {
  countRecentSessions: (ipHash: string, sincePb: string) => Promise<number>;
  countActiveSessions: (nowPb: string) => Promise<number>;
  createDemoUser: (data: Record<string, unknown>) => Promise<{ id: string }>;
  createDemoSession: (data: Record<string, unknown>) => Promise<{ id: string }>;
  createClientsBatch: (rows: Record<string, unknown>[]) => Promise<string[]>;
  updateUserCounter: (userId: string, counter: number) => Promise<unknown>;
  createInvoicesBatch: (rows: Record<string, unknown>[]) => Promise<string[]>;
  createDetailsBatch: (rows: Array<readonly [string, Record<string, unknown>]>) => Promise<unknown>;
  updateSessionSim: (sessionId: string, sim: SimState) => Promise<unknown>;
  authenticate: (email: string, password: string) => Promise<AuthSession>;
  ensureTenant: (owner: Profile) => Promise<unknown>;
  warmInsights: (userId: string) => Promise<unknown>;
  getSession: (userId: string) => Promise<DemoSessionRecord | null>;
  updateUserClaim: (userId: string, data: {
    email: string;
    password: string;
    passwordConfirm: string;
    business_name: string;
    name: string;
    plan: "free";
  }) => Promise<unknown>;
  listSimulatedClients: (userId: string) => Promise<Array<{ id: string }>>;
  listUserInvoicesForClaim: (userId: string) => Promise<Array<{ id: string; client: string; source?: string }>>;
  deleteClient: (clientId: string) => Promise<unknown>;
  deleteInvoice: (invoiceId: string) => Promise<unknown>;
  listUserBriefIds: (userId: string) => Promise<string[]>;
  deleteBrief: (briefId: string) => Promise<unknown>;
  markSessionClaimed: (sessionId: string) => Promise<unknown>;
  invalidateInsights: (userId: string) => void;
}

export const hashIp = (ip: string, secret = process.env.DEMO_SECRET ?? "demo") =>
  createHash("sha256").update(`${secret}:${ip}`).digest("hex").slice(0, 32);

export const pbDate = (d: Date) => d.toISOString().replace("T", " ");

const randomCode = (n: number) =>
  randomBytes(n * 2).toString("base64url").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, n);

export class SandboxLimit extends Error {}

/** A time on a given India-time date, as an ISO timestamp (hour in IST). */
export function atIST(date: string, hour: number, minute = 0): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + ((hour - 5.5) * 60 + minute) * 60_000).toISOString();
}

export async function cleanupExpiredWithDeps(deps: SandboxCleanupDeps) {
  const now = (deps.now ?? (() => new Date()))();
  const expired = await deps.listExpiredSessions(pbDate(now));
  for (const s of expired) {
    if (s.user_id) {
      await deps.deleteTenant(tenantOf(s.user_id)).catch(() => {});
      await deps.deleteUser(s.user_id).catch(() => {});
    }
    await deps.deleteSession(s.id).catch(() => {});
  }
  return expired.length;
}

export interface CreateSandboxOpts {
  isProd?: boolean;
  demoSecret?: string;
  now?: () => Date;
  today?: string;
  random?: () => number;
  code?: (n: number) => string;
  password?: () => string;
}

export async function createSandboxWithStore(ip: string, store: SandboxStore, opts: CreateSandboxOpts = {}) {
  const nowFn = opts.now ?? (() => new Date());
  await cleanupExpiredWithDeps({ ...store, now: nowFn });

  const now = nowFn();
  const maxPerIpPerDay = opts.isProd ? 5 : Infinity;
  const ipHash = hashIp(ip, opts.demoSecret);
  const since = pbDate(new Date(now.getTime() - 86_400_000));
  const recentCount = await store.countRecentSessions(ipHash, since);
  if (recentCount >= maxPerIpPerDay) {
    throw new SandboxLimit("You've started several demos today. Please try again tomorrow, or sign up to keep one.");
  }
  const activeCount = await store.countActiveSessions(pbDate(now));
  if (activeCount >= MAX_ACTIVE) {
    throw new SandboxLimit("The live demo is busy right now. Please try again in a few minutes.");
  }

  const expiresAt = new Date(now.getTime() + SANDBOX_TTL_MIN * 60_000);
  const password = (opts.password ?? (() => randomBytes(24).toString("base64url")))();
  const email = `demo-${(opts.code ?? randomCode)(10)}@${DEMO_EMAIL_DOMAIN}`;
  const user = await store.createDemoUser({
    email,
    password,
    passwordConfirm: password,
    emailVisibility: false,
    ...DEMO_BUSINESS,
    plan: "pro",
    invoice_counter: 0,
  });
  const session = await store.createDemoSession({
    ip_hash: ipHash,
    user_id: user.id,
    expires_at: pbDate(expiresAt),
    claimed: false,
    days_forwarded: 0,
  });

  try {
    const sim = await seedSandboxWithStore(store, user.id, opts.today ?? todayIST(now), opts.random ?? Math.random);
    await store.updateSessionSim(session.id, sim);
    const auth = await store.authenticate(email, password);
    const owner = auth.record as unknown as Profile;
    await store.ensureTenant(owner);
    await store.warmInsights(user.id).catch(() => {});
    return { auth, expiresAt };
  } catch (err) {
    await store.deleteUser(user.id).catch(() => {});
    throw err;
  }
}

async function seedSandboxWithStore(
  store: SandboxStore,
  userId: string,
  today: string,
  rand: () => number,
): Promise<SimState> {
  const clientIds: Record<string, string> = {};
  const createdClientIds = await store.createClientsBatch(
    DEMO_CLIENTS.map((c) => ({
      user: userId,
      name: c.name,
      phone: c.phone,
      email: c.email,
      city: c.city,
      state: c.state,
      gst_number: c.gst_number,
      source: "simulated",
    })),
  );
  DEMO_CLIENTS.forEach((c, i) => {
    clientIds[c.key] = createdClientIds[i];
  });

  let history: SimInvoice[] = [];
  let seedN = 0;
  for (let attempt = 0; attempt < 12; attempt++) {
    seedN = Math.floor(rand() * 1e9);
    history = simulateHistory({ today, seed: seedN });
    const open = history.filter((h) => !h.paid_on);
    const late = open.filter((h) => h.due_date < today);
    if (open.length >= 9 && open.length <= 18 && late.length >= 3 && late.length <= 8) break;
  }

  const byKey = new Map(DEMO_CLIENTS.map((c) => [c.key, c]));
  const counters: Record<string, number> = {};
  const invRows = history.map((h) => {
    const c = byKey.get(h.client)!;
    const year = h.invoice_date.slice(0, 4);
    counters[year] = (counters[year] ?? 0) + 1;
    const supply = supplyType(DEMO_BUSINESS.gst_number, DEMO_BUSINESS.state, c.gst_number, c.state);
    const lateNow = !h.paid_on && h.due_date < today;
    const reminders = lateNow
      ? Math.min(3, Math.floor((Date.parse(today) - Date.parse(h.due_date)) / (10 * 86_400_000)) + (rand() < 0.5 ? 1 : 0))
      : 0;
    return {
      user: userId,
      client: clientIds[h.client],
      invoice_number: `${DEMO_BUSINESS.invoice_prefix}-${year}-${String(counters[year]).padStart(3, "0")}`,
      status: h.paid_on ? "paid" : "sent",
      invoice_date: h.invoice_date,
      due_date: h.due_date,
      gst_rate: h.gst_rate,
      supply_type: supply,
      ...computeTotals(h.items, h.gst_rate, supply),
      sent_at: atIST(h.invoice_date, h.sent_hour),
      paid_at: h.paid_on ? atIST(h.paid_on, 10 + (h.sent_hour % 9), 17) : "",
      reminder_count: reminders,
      last_reminder_at: reminders ? atIST(addDays(today, -Math.floor(rand() * 5) - 1), 11) : "",
      terms: `Payment due within ${c.terms} days.`,
      source: "simulated",
      notes: "",
    };
  });
  const year = today.slice(0, 4);
  await store.updateUserCounter(userId, counters[year] ?? 0);

  const invIds: string[] = [];
  for (let i = 0; i < invRows.length; i += 100) {
    const ids = await store.createInvoicesBatch(invRows.slice(i, i + 100));
    invIds.push(...ids);
  }
  const itemRows = history.flatMap((h, i) =>
    h.items.map((it, k) => ({
      invoice: invIds[i],
      description: it.description,
      hsn_sac: it.hsn_sac,
      quantity: it.quantity,
      rate: it.rate,
      amount: it.quantity * it.rate,
      sort_order: k,
    })),
  );
  const recentFrom = addDays(today, -30);
  const link = (i: number) => `/pay/${invIds[i]}`;
  const msgRows: Array<Record<string, unknown> & { i: number }> = [];
  history.forEach((h, i) => {
    const row = invRows[i];
    const c = byKey.get(h.client)!;
    const first = greetName(c.name, c.gst_number);
    if (h.invoice_date >= recentFrom) {
      msgRows.push({
        kind: "invoice",
        body: `Hi ${first}, here is invoice ${row.invoice_number} from ${DEMO_BUSINESS.business_name}.\n\n*Amount:* ${formatCurrency(row.total)}\n\nView and pay by UPI: ${link(i)}`,
        at: row.sent_at,
        i,
      });
    }
    if (h.paid_on && h.paid_on >= recentFrom) {
      msgRows.push({
        kind: "client_reply",
        body: `Paid ${formatCurrency(row.total)} for ${row.invoice_number}.`,
        at: row.paid_at,
        i,
      });
    }
    if (row.reminder_count) {
      msgRows.push({
        kind: "reminder",
        body: `Hi ${first}, a reminder that invoice ${row.invoice_number} for ${formatCurrency(row.total)} is past due. You can pay here: ${link(i)}`,
        at: row.last_reminder_at,
        i,
      });
    }
  });
  const rows: Array<readonly [string, Record<string, unknown>]> = [
    ...itemRows.map((r) => ["invoice_items", r] as const),
    ...msgRows.map(({ i, ...m }) => [
      "invoice_messages",
      {
        ...m,
        user: userId,
        client: invRows[i].client,
        invoice: invIds[i],
        channel: "demo",
        ai_written: false,
        tone: "",
      },
    ] as const),
  ];
  for (let i = 0; i < rows.length; i += 100) {
    await store.createDetailsBatch(rows.slice(i, i + 100));
  }

  return {
    seed: seedN,
    clients: Object.fromEntries(
      DEMO_CLIENTS.map((c) => [clientIds[c.key], { habit: c.habit, terms: c.terms, perMonth: c.perMonth, key: c.key }]),
    ),
  };
}

export async function claimSandboxWithStore(
  userId: string,
  email: string,
  password: string,
  businessName: string,
  store: SandboxStore,
): Promise<AuthSession> {
  const session = await store.getSession(userId);
  if (!session) throw new Error("no session");
  await store.updateUserClaim(userId, {
    email,
    password,
    passwordConfirm: password,
    business_name: businessName,
    name: businessName,
    plan: "free",
  });
  const sims = await store.listSimulatedClients(userId);
  const theirInvoices = await store.listUserInvoicesForClaim(userId);
  const keepClients = new Set(theirInvoices.filter((i) => i.source !== "simulated").map((i) => i.client));
  for (const c of sims) if (!keepClients.has(c.id)) await store.deleteClient(c.id);
  for (const i of theirInvoices) if (i.source === "simulated" && keepClients.has(i.client)) await store.deleteInvoice(i.id);
  const briefs = await store.listUserBriefIds(userId);
  for (const briefId of briefs) await store.deleteBrief(briefId);
  await store.markSessionClaimed(session.id);
  store.invalidateInsights(userId);
  return store.authenticate(email, password);
}
