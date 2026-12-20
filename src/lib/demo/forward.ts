/**
 * "Fast-forward a week" for a demo sandbox.
 *
 * 1. Record what the models predict right now (money due this week, who is
 *    likely to pay late).
 * 2. Move every date in the sandbox a week into the past, so "today" is a week
 *    later.
 * 3. Play that week out: each open invoice is paid, or not, by drawing from the
 *    client's hidden habits (conditioned on it being unpaid so far); retainer
 *    clients get their next invoice.
 * 4. Compare the prediction with what happened.
 */

import { createPBAdminClient } from "@/lib/pb/server";
import { getInsights, invalidateInsights } from "@/lib/ai/insights";
import type { Client, Invoice, Profile } from "@/lib/types";
import { getSession } from "./sandbox";
import type { DemoSessionRecord } from "./sandbox-logic";
import { fastForwardWithStore, ForwardLimit, type ForwardEvent, type ForwardResult } from "./forward-logic";

export { ForwardLimit, type ForwardEvent, type ForwardResult };

export async function fastForward(owner: Profile): Promise<ForwardResult> {
  const pb = await createPBAdminClient();
  return fastForwardWithStore(owner, {
    getSession: async (userId) => (await getSession(userId)) as unknown as DemoSessionRecord | null,
    invalidateInsights,
    getInsights,
    listShiftRecords: async (userId) => {
      const f = pb.filter("user = {:u}", { u: userId });
      const [invoices, messages] = await Promise.all([
        pb.collection("invoices").getFullList({ filter: f, fields: "id,invoice_date,due_date,sent_at,paid_at,claimed_at,last_reminder_at" }),
        pb.collection("invoice_messages").getFullList({ filter: f, fields: "id,at,created" }),
      ]);
      return {
        invoices: invoices as unknown as Array<Pick<Invoice, "id" | "invoice_date" | "due_date" | "sent_at" | "paid_at" | "claimed_at" | "last_reminder_at">>,
        messages: messages as unknown as Array<{ id: string; at: string; created: string }>,
      };
    },
    applyShifts: async (ops) => {
      for (let i = 0; i < ops.length; i += 100) {
        const b = pb.createBatch();
        for (const [col, id, data] of ops.slice(i, i + 100)) b.collection(col).update(id, data);
        await b.send();
      }
    },
    listInvoices: async (userId) =>
      (await pb.collection("invoices").getFullList({ filter: pb.filter("user = {:u}", { u: userId }) })) as unknown as Invoice[],
    listClients: async (userId) =>
      (await pb.collection("clients").getFullList({ filter: pb.filter("user = {:u}", { u: userId }) })) as unknown as Client[],
    getUserCounterAndPrefix: async (userId) => {
      const fresh = await pb.collection("users").getOne(userId, { fields: "invoice_counter,invoice_prefix" });
      return {
        invoice_counter: Number(fresh.invoice_counter) || 0,
        invoice_prefix: String(fresh.invoice_prefix || ""),
      };
    },
    createInvoice: async (data) => {
      const inv = await pb.collection("invoices").create(data);
      return { id: inv.id, total: Number(inv.total) };
    },
    updateUserCounter: (userId, counter) => pb.collection("users").update(userId, { invoice_counter: counter }),
    applyWeekBatch: async (ops) => {
      const writes = pb.createBatch();
      for (const op of ops) {
        if (op.type === "update") writes.collection(op.collection).update(op.id, op.data);
        else writes.collection(op.collection).create(op.data);
      }
      await writes.send();
    },
    updateSessionDaysForwarded: (sessionId, daysForwarded) =>
      pb.collection("invoice_demo_sessions").update(sessionId, { days_forwarded: daysForwarded }),
  });
}
