import { chooseTone, whatsappLink, withLink, type Language, type Tone } from "./ai/reminders.ts";
import { todayIST } from "./dates.ts";
import { computeTotals, supplyType } from "./gst.ts";
import {
  DEMO_EMAIL_DOMAIN,
  effectiveStatus,
  isDemoUser,
  isValidRecordId,
  tenantOf,
  thankYouMessage,
} from "./invoice-state.ts";
import { invoiceMessage } from "./messages.ts";
import type { Client, Invoice, InvoiceItem, InvoiceStatus, Message, Profile, Source } from "./types.ts";
import { formatCurrency } from "./utils.ts";
import { cleanInvoice, InputError, type InvoiceInput } from "./validation.ts";

export type ActionResult<T> =
  | { ok: true; status: number; body: T }
  | { ok: false; status: number; error: string };

export interface OwnedInvoiceRecord {
  invoice: Invoice;
  client: Client;
  items: InvoiceItem[];
  messages: Message[];
}

export interface ConfirmPaymentDeps {
  getInvoice: (userId: string, id: string) => Promise<OwnedInvoiceRecord | null>;
  setStatus: (userId: string, id: string, status: InvoiceStatus, extra?: Record<string, unknown>) => Promise<void>;
  logMessage: (m: Omit<Message, "id" | "created" | "at">) => Promise<unknown>;
  now?: () => string;
}

export async function confirmInvoicePayment(
  owner: Profile,
  id: string,
  deps: ConfirmPaymentDeps,
): Promise<ActionResult<{ ok: true; thankYou: string; phone: string }>> {
  const found = await deps.getInvoice(owner.id, id);
  if (!found) return { ok: false, status: 404, error: "Not found" };
  const { invoice, client } = found;
  if (!["sent", "overdue", "payment_pending"].includes(invoice.status)) {
    return { ok: false, status: 400, error: "This invoice isn't waiting for payment." };
  }
  const now = (deps.now ?? (() => new Date().toISOString()))();
  await deps.setStatus(owner.id, invoice.id, "paid", { paid_at: now });
  const text = thankYouMessage(invoice, client, owner);
  if (isDemoUser(owner)) {
    await deps.logMessage({
      user: owner.id,
      client: client.id,
      invoice: invoice.id,
      kind: "thank_you",
      channel: "demo",
      body: text,
      tone: "",
      ai_written: false,
    });
  }
  return { ok: true, status: 200, body: { ok: true, thankYou: text, phone: client.phone } };
}

export interface PublicPayData {
  invoice: Invoice;
  user: { business_name?: string; upi_id?: string; city?: string };
  client: { name: string; user?: string };
  items: Array<Pick<InvoiceItem, "description" | "quantity" | "rate" | "amount">>;
}

export interface PublicPayResult {
  invoice_number: string;
  invoice_date: string;
  due_date: string;
  status: InvoiceStatus;
  subtotal: number;
  gst_amount: number;
  gst_rate: number;
  total: number;
  business_name: string;
  business_city: string;
  upi_id: string | null;
  client_name: string;
  items: Array<Pick<InvoiceItem, "description" | "quantity" | "rate" | "amount">>;
}

export interface PublicPayDeps {
  rateLimit: (key: string, limit: number, windowMs: number) => boolean;
  loadPayData: (id: string) => Promise<PublicPayData>;
  today?: string;
}

export async function getPublicPayInvoice(
  id: string,
  ip: string,
  deps: PublicPayDeps,
): Promise<ActionResult<PublicPayResult>> {
  if (!deps.rateLimit(`pay:${ip}`, 60, 60_000)) {
    return { ok: false, status: 429, error: "Too many requests" };
  }
  if (!isValidRecordId(id)) {
    return { ok: false, status: 404, error: "Invoice not found" };
  }
  try {
    const { invoice: inv, user, client, items } = await deps.loadPayData(id);
    if (inv.status === "draft" || inv.status === "cancelled" || (client.user !== undefined && client.user !== inv.user)) {
      return { ok: false, status: 404, error: "Invoice not found" };
    }
    return {
      ok: true,
      status: 200,
      body: {
        invoice_number: inv.invoice_number,
        invoice_date: inv.invoice_date,
        due_date: inv.due_date,
        status: effectiveStatus(inv, deps.today),
        subtotal: inv.subtotal,
        gst_amount: inv.gst_amount,
        gst_rate: inv.gst_rate,
        total: inv.total,
        business_name: user.business_name || "Business",
        business_city: user.city || "",
        upi_id: user.upi_id || null,
        client_name: client.name,
        items,
      },
    };
  } catch {
    return { ok: false, status: 404, error: "Invoice not found" };
  }
}

export interface ClaimPayDeps {
  rateLimit: (key: string, limit: number, windowMs: number) => boolean;
  getInvoiceById: (id: string) => Promise<Invoice>;
  markPending: (id: string, claimedAt: string) => Promise<void>;
  invalidateInsights: (userId: string) => void;
  getOwnerEmail: (userId: string) => Promise<string>;
  createDemoReply: (data: {
    user: string;
    client: string;
    invoice: string;
    kind: "client_reply";
    channel: "demo";
    body: string;
    at: string;
  }) => Promise<unknown>;
  today?: string;
  now?: () => string;
}

export async function claimInvoicePayment(
  id: string,
  ip: string,
  deps: ClaimPayDeps,
): Promise<ActionResult<{ ok: true }>> {
  if (!deps.rateLimit(`claim-pay:${ip}`, 10, 10 * 60_000)) {
    return { ok: false, status: 429, error: "Too many requests" };
  }
  if (!isValidRecordId(id)) {
    return { ok: false, status: 404, error: "Invoice not found" };
  }
  try {
    const inv = await deps.getInvoiceById(id);
    const status = effectiveStatus(inv, deps.today);
    if (status === "payment_pending") return { ok: true, status: 200, body: { ok: true } };
    if (status !== "sent" && status !== "overdue") {
      return { ok: false, status: 400, error: "This invoice isn't waiting for payment." };
    }
    const now = (deps.now ?? (() => new Date().toISOString()))();
    await deps.markPending(id, now);
    deps.invalidateInsights(inv.user);
    const email = await deps.getOwnerEmail(inv.user);
    if (String(email).endsWith(`@${DEMO_EMAIL_DOMAIN}`)) {
      await deps.createDemoReply({
        user: inv.user,
        client: inv.client,
        invoice: id,
        kind: "client_reply",
        channel: "demo",
        body: `Paid ${formatCurrency(inv.total)} by UPI for ${inv.invoice_number}. Please check.`,
        at: now,
      });
    }
    return { ok: true, status: 200, body: { ok: true } };
  } catch {
    return { ok: false, status: 404, error: "Invoice not found" };
  }
}

export interface SendInvoiceDeps {
  getInvoice: (userId: string, id: string) => Promise<OwnedInvoiceRecord | null>;
  setStatus: (userId: string, id: string, status: InvoiceStatus, extra?: Record<string, unknown>) => Promise<void>;
  logMessage: (m: Omit<Message, "id" | "created" | "at">) => Promise<unknown>;
  now?: () => string;
}

export async function sendInvoice(
  owner: Profile,
  id: string,
  baseUrl: string,
  deps: SendInvoiceDeps,
): Promise<ActionResult<{ ok: true; text: string; whatsapp: string; demo: boolean }>> {
  const found = await deps.getInvoice(owner.id, id);
  if (!found) return { ok: false, status: 404, error: "Not found" };
  const { invoice, client } = found;
  if (["paid", "cancelled"].includes(invoice.status)) {
    return { ok: false, status: 400, error: "This invoice is already closed." };
  }
  if (!client.phone) {
    return { ok: false, status: 400, error: `Add a phone number for ${client.name} first.` };
  }
  const text = invoiceMessage(invoice, client, owner, `${baseUrl}/pay/${invoice.id}`);
  if (invoice.status === "draft") {
    const now = (deps.now ?? (() => new Date().toISOString()))();
    await deps.setStatus(owner.id, invoice.id, "sent", { sent_at: now });
  }
  await deps.logMessage({
    user: owner.id,
    client: client.id,
    invoice: invoice.id,
    kind: "invoice",
    channel: isDemoUser(owner) ? "demo" : "whatsapp_link",
    body: text,
    tone: "",
    ai_written: false,
  });
  return {
    ok: true,
    status: 200,
    body: { ok: true, text, whatsapp: whatsappLink(client.phone, text), demo: isDemoUser(owner) },
  };
}

const TONES: Tone[] = ["friendly", "firm", "final"];

export interface ReminderDeps {
  getInvoice: (userId: string, id: string) => Promise<OwnedInvoiceRecord | null>;
  setStatus: (userId: string, id: string, status: InvoiceStatus, extra?: Record<string, unknown>) => Promise<void>;
  logMessage: (m: Omit<Message, "id" | "created" | "at">) => Promise<unknown>;
  rateLimit: (key: string, limit: number, windowMs: number) => boolean;
  ensureTenant: (owner: Profile) => Promise<unknown>;
  draftReminder: (opts: {
    tenant: string;
    inv: Invoice;
    client: Client;
    owner: Profile;
    tone: Tone;
    language: Language;
    today: string;
  }) => Promise<{ text: string; ai: boolean }>;
  today?: string;
  now?: () => string;
}

export type ReminderResult =
  | { ok: true; whatsapp: string }
  | { text: string; ai: boolean; tone: Tone; suggested: Tone; language: Language; preview: string };

export async function handleReminder(
  owner: Profile,
  id: string,
  body: Record<string, unknown>,
  ip: string,
  baseUrl: string,
  deps: ReminderDeps,
): Promise<ActionResult<ReminderResult>> {
  const found = await deps.getInvoice(owner.id, id);
  if (!found) return { ok: false, status: 404, error: "Not found" };
  const { invoice, client } = found;
  if (!["sent", "overdue"].includes(invoice.status)) {
    return { ok: false, status: 400, error: "Reminders are for invoices that are still unpaid." };
  }
  const today = deps.today ?? todayIST();
  const link = `${baseUrl}/pay/${invoice.id}`;

  if (body.send === true) {
    const text = typeof body.text === "string" ? body.text.trim().slice(0, 1000) : "";
    if (!text) return { ok: false, status: 400, error: "The message is empty." };
    if (!client.phone) return { ok: false, status: 400, error: `Add a phone number for ${client.name} first.` };
    const final = text.includes("{link}") ? withLink(text, link) : text.includes(link) ? text : `${text}\n\n${link}`;
    const tone = TONES.includes(body.tone as Tone) ? (body.tone as string) : "";
    await deps.logMessage({
      user: owner.id,
      client: client.id,
      invoice: invoice.id,
      kind: "reminder",
      channel: isDemoUser(owner) ? "demo" : "whatsapp_link",
      body: final,
      tone,
      ai_written: body.ai === true,
    });
    const now = (deps.now ?? (() => new Date().toISOString()))();
    await deps.setStatus(owner.id, invoice.id, invoice.status, {
      reminder_count: (invoice.reminder_count || 0) + 1,
      last_reminder_at: now,
    });
    return { ok: true, status: 200, body: { ok: true, whatsapp: whatsappLink(client.phone, final) } };
  }

  if (!deps.rateLimit(`remind:${owner.id}`, 20, 60 * 60_000) || !deps.rateLimit(`remind-ip:${ip}`, 30, 60 * 60_000)) {
    return { ok: false, status: 429, error: "You've drafted a lot of reminders. Please try again in a while." };
  }
  const suggested = chooseTone(invoice, today);
  const tone = TONES.includes(body.tone as Tone) ? (body.tone as Tone) : suggested;
  const language: Language = body.language === "hinglish" ? "hinglish" : "en";
  await deps.ensureTenant(owner);
  const draft = await deps.draftReminder({
    tenant: tenantOf(owner.id),
    inv: invoice,
    client,
    owner,
    tone,
    language,
    today,
  });
  return {
    ok: true,
    status: 200,
    body: { text: draft.text, ai: draft.ai, tone, suggested, language, preview: withLink(draft.text, link) },
  };
}

export interface OwnedInvoiceBundleDeps {
  getInvoiceById: (id: string) => Promise<Invoice>;
  getItems: (invoiceId: string) => Promise<InvoiceItem[]>;
  getClientById: (clientId: string) => Promise<Client>;
  getMessages: (invoiceId: string) => Promise<Message[]>;
  today?: string;
}

export async function resolveOwnedInvoiceBundle(
  userId: string,
  id: string,
  deps: OwnedInvoiceBundleDeps,
): Promise<OwnedInvoiceRecord | null> {
  if (!isValidRecordId(id)) return null;
  let inv: Invoice;
  try {
    inv = await deps.getInvoiceById(id);
  } catch {
    return null;
  }
  if (inv.user !== userId) return null;
  const [items, client, messages] = await Promise.all([
    deps.getItems(id),
    deps.getClientById(inv.client),
    deps.getMessages(id),
  ]);
  if (client.user !== userId) return null;
  return {
    invoice: { ...inv, status: effectiveStatus(inv, deps.today) },
    items,
    client,
    messages,
  };
}

export interface CreateInvoiceRow {
  user: string;
  client: string;
  invoice_number: string;
  status: "draft" | "sent";
  invoice_date: string;
  due_date: string;
  gst_rate: number;
  supply_type: "intra" | "inter";
  subtotal: number;
  gst_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total: number;
  notes: string;
  terms: string;
  source: Source;
  sent_at: string;
  reminder_count: 0;
}

export interface CreateInvoiceItemRow {
  invoice: string;
  description: string;
  hsn_sac: string;
  quantity: number;
  rate: number;
  amount: number;
  sort_order: number;
}

export interface CreateInvoiceRecordDeps {
  getClient: (userId: string, id: string) => Promise<Client | null>;
  getUserNumbering: (userId: string) => Promise<{ invoice_counter?: unknown; invoice_prefix?: unknown }>;
  updateUserCounter: (userId: string, counter: number) => Promise<unknown>;
  createInvoice: (data: CreateInvoiceRow) => Promise<Invoice>;
  createItems: (items: CreateInvoiceItemRow[]) => Promise<unknown>;
  invalidateInsights: (userId: string) => void;
  now?: () => Date;
}

export async function createInvoiceRecord(
  owner: Profile,
  input: InvoiceInput,
  status: "draft" | "sent",
  deps: CreateInvoiceRecordDeps,
): Promise<Invoice> {
  const client = await deps.getClient(owner.id, input.client);
  if (!client) throw new InputError("That client doesn't exist.");
  const now = (deps.now ?? (() => new Date()))();
  const fresh = await deps.getUserNumbering(owner.id);
  const n = (Number(fresh.invoice_counter) || 0) + 1;
  await deps.updateUserCounter(owner.id, n);
  const prefix = (fresh.invoice_prefix as string) || "INV";
  const invoiceNumber = `${prefix}-${now.getFullYear()}-${String(n).padStart(3, "0")}`;

  const supply = supplyType(owner.gst_number, owner.state, client.gst_number, client.state);
  const totals = computeTotals(input.items, input.gst_rate, supply);
  const invoice = await deps.createInvoice({
    user: owner.id,
    client: client.id,
    invoice_number: invoiceNumber,
    status,
    invoice_date: input.invoice_date,
    due_date: input.due_date,
    gst_rate: input.gst_rate,
    supply_type: supply,
    ...totals,
    notes: input.notes,
    terms: input.terms,
    source: input.source,
    sent_at: status === "sent" ? now.toISOString() : "",
    reminder_count: 0,
  });
  await deps.createItems(
    input.items.map((it, i) => ({
      invoice: invoice.id,
      description: it.description,
      hsn_sac: it.hsn_sac ?? "",
      quantity: it.quantity,
      rate: it.rate,
      amount: Math.round(it.quantity * it.rate * 100) / 100,
      sort_order: i,
    })),
  );
  deps.invalidateInsights(owner.id);
  return invoice;
}

export async function listOwnerInvoices(
  owner: Profile,
  deps: { listInvoices: (userId: string) => Promise<Invoice[]> },
): Promise<ActionResult<{ invoices: Invoice[] }>> {
  return { ok: true, status: 200, body: { invoices: await deps.listInvoices(owner.id) } };
}

export interface CreateOwnerInvoiceDeps {
  createInvoice: (owner: Profile, input: InvoiceInput, status: "draft") => Promise<Invoice>;
  today?: string;
}

export async function createOwnerInvoice(
  owner: Profile,
  body: Record<string, unknown>,
  deps: CreateOwnerInvoiceDeps,
): Promise<ActionResult<{ invoice: Invoice }>> {
  try {
    const input = cleanInvoice(body, deps.today);
    const invoice = await deps.createInvoice(owner, input, "draft");
    return { ok: true, status: 201, body: { invoice } };
  } catch (err) {
    if (err instanceof InputError) {
      return { ok: false, status: 400, error: err.message };
    }
    throw err;
  }
}

export async function getOwnerInvoice(
  owner: Profile,
  id: string,
  deps: { getInvoice: (userId: string, id: string) => Promise<OwnedInvoiceRecord | null> },
): Promise<ActionResult<OwnedInvoiceRecord>> {
  const found = await deps.getInvoice(owner.id, id);
  if (!found) return { ok: false, status: 404, error: "Not found" };
  return { ok: true, status: 200, body: found };
}

export interface PatchOwnerInvoiceDeps {
  getInvoice: (userId: string, id: string) => Promise<OwnedInvoiceRecord | null>;
  setStatus: (userId: string, id: string, status: InvoiceStatus, extra?: Record<string, unknown>) => Promise<void>;
}

export async function patchOwnerInvoice(
  owner: Profile,
  id: string,
  body: Record<string, unknown>,
  deps: PatchOwnerInvoiceDeps,
): Promise<ActionResult<{ ok: true }>> {
  const found = await deps.getInvoice(owner.id, id);
  if (!found) return { ok: false, status: 404, error: "Not found" };
  const { invoice } = found;
  const action = body.action;
  if (action === "cancel" && invoice.status !== "paid") {
    await deps.setStatus(owner.id, invoice.id, "cancelled");
  } else if (action === "reopen" && invoice.status === "payment_pending") {
    // The client said they paid but nothing arrived.
    await deps.setStatus(owner.id, invoice.id, "sent", { claimed_at: "" });
  } else {
    return { ok: false, status: 400, error: "That change isn't allowed for this invoice." };
  }
  return { ok: true, status: 200, body: { ok: true } };
}

export interface DeleteOwnerInvoiceDeps {
  getInvoice: (userId: string, id: string) => Promise<OwnedInvoiceRecord | null>;
  deleteInvoice: (id: string) => Promise<unknown>;
  invalidateInsights: (userId: string) => void;
}

export async function deleteOwnerInvoice(
  owner: Profile,
  id: string,
  deps: DeleteOwnerInvoiceDeps,
): Promise<ActionResult<{ ok: true }>> {
  const found = await deps.getInvoice(owner.id, id);
  if (!found) return { ok: false, status: 404, error: "Not found" };
  if (found.invoice.status !== "draft") {
    return { ok: false, status: 400, error: "Only drafts can be deleted. Cancel a sent invoice instead." };
  }
  await deps.deleteInvoice(found.invoice.id);
  deps.invalidateInsights(owner.id);
  return { ok: true, status: 200, body: { ok: true } };
}
