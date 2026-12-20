/**
 * Reads and writes, always scoped to one verified user.
 *
 * Routes call `getOwner()` first (which verifies the session with PocketBase)
 * and pass the user id in; queries then run with the server's admin session
 * and bound filter parameters, so no user input is ever pasted into a filter.
 */

import { createPBAdminClient } from "@/lib/pb/server";
import { todayIST } from "@/lib/dates";
import { DEMO_EMAIL_DOMAIN, effectiveStatus, isDemoUser, isValidRecordId } from "@/lib/invoice-state";
import { resolveOwnedClient } from "@/lib/clients-workflow";
import { createInvoiceRecord, resolveOwnedInvoiceBundle } from "@/lib/invoice-workflow";
import { cleanClient, cleanInvoice, InputError, PROFILE_FIELDS, type InvoiceInput } from "@/lib/validation";
import type { Client, Invoice, InvoiceItem, InvoiceStatus, Message, Profile } from "@/lib/types";
import { invalidateInsights } from "@/lib/ai/insights";

export { DEMO_EMAIL_DOMAIN, effectiveStatus, isDemoUser, InputError, PROFILE_FIELDS, cleanClient, cleanInvoice, type InvoiceInput };

export async function listClients(userId: string): Promise<Client[]> {
  const pb = await createPBAdminClient();
  return (await pb.collection("clients").getFullList({ filter: pb.filter("user = {:u}", { u: userId }), sort: "name" })) as unknown as Client[];
}

export async function listInvoices(userId: string): Promise<Invoice[]> {
  const pb = await createPBAdminClient();
  const rows = (await pb.collection("invoices").getFullList({
    filter: pb.filter("user = {:u}", { u: userId }), sort: "-invoice_date,-invoice_number",
  })) as unknown as Invoice[];
  const today = todayIST();
  return rows.map((i) => ({ ...i, status: effectiveStatus(i, today) }));
}

export async function getInvoice(userId: string, id: string) {
  if (!isValidRecordId(id)) return null;
  const pb = await createPBAdminClient();
  return resolveOwnedInvoiceBundle(userId, id, {
    getInvoiceById: (invoiceId) => pb.collection("invoices").getOne(invoiceId) as unknown as Promise<Invoice>,
    getItems: (invoiceId) =>
      pb.collection("invoice_items").getFullList({ filter: pb.filter("invoice = {:i}", { i: invoiceId }), sort: "sort_order" }) as unknown as Promise<InvoiceItem[]>,
    getClientById: (clientId) => pb.collection("clients").getOne(clientId) as unknown as Promise<Client>,
    getMessages: (invoiceId) =>
      pb.collection("invoice_messages").getFullList({ filter: pb.filter("invoice = {:i}", { i: invoiceId }), sort: "created" }) as unknown as Promise<Message[]>,
  });
}

export async function getClient(userId: string, id: string): Promise<Client | null> {
  if (!isValidRecordId(id)) return null;
  const pb = await createPBAdminClient();
  return resolveOwnedClient(userId, id, (clientId) => pb.collection("clients").getOne(clientId) as unknown as Promise<Client>);
}

export async function createInvoice(owner: Profile, input: InvoiceInput, status: "draft" | "sent" = "draft"): Promise<Invoice> {
  const pb = await createPBAdminClient();
  return createInvoiceRecord(owner, input, status, {
    getClient,
    getUserNumbering: (userId) => pb.collection("users").getOne(userId, { fields: "invoice_counter,invoice_prefix" }),
    updateUserCounter: (userId, counter) => pb.collection("users").update(userId, { invoice_counter: counter }),
    createInvoice: (data) => pb.collection("invoices").create(data) as unknown as Promise<Invoice>,
    createItems: async (items) => {
      const batch = pb.createBatch();
      for (const item of items) batch.collection("invoice_items").create(item);
      return batch.send();
    },
    invalidateInsights,
  });
}

export async function setStatus(userId: string, id: string, status: InvoiceStatus, extra: Record<string, unknown> = {}) {
  const pb = await createPBAdminClient();
  await pb.collection("invoices").update(id, { status, ...extra });
  invalidateInsights(userId);
}

export async function logMessage(m: Omit<Message, "id" | "created" | "at">) {
  const pb = await createPBAdminClient();
  return (await pb.collection("invoice_messages").create({ ...m, at: new Date().toISOString() })) as unknown as Message;
}
