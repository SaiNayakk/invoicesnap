/**
 * Live demo sandboxes. Each visitor gets a real, private InvoiceSnap account:
 * a studio profile, 14 clients, a year of invoices and payments, and the last
 * month's WhatsApp messages, so every screen, model and AI feature runs on the
 * real code paths. Sandboxes expire and are deleted with everything in them.
 */

import PocketBase from "pocketbase";
import { createPBAdminClient } from "@/lib/pb/server";
import { getInsights, invalidateInsights } from "@/lib/ai/insights";
import { ensureTenant } from "@/lib/ai/tenant";
import { ai } from "@/lib/ai/client";
import {
  atIST,
  claimSandboxWithStore,
  cleanupExpiredWithDeps,
  createSandboxWithStore,
  hashIp,
  SANDBOX_TTL_MIN,
  SandboxLimit,
  type DemoSessionRecord,
  type SandboxStore,
  type SimState,
} from "./sandbox-logic";

export { atIST, hashIp, SANDBOX_TTL_MIN, SandboxLimit, type SimState };

function makeStore(pb: PocketBase): SandboxStore {
  return {
    listExpiredSessions: async (nowPb) =>
      (await pb.collection("invoice_demo_sessions").getFullList({
        filter: pb.filter("expires_at < {:now} && claimed = false", { now: nowPb }),
      })) as unknown as DemoSessionRecord[],
    deleteTenant: (tenant) => ai.deleteTenant(tenant),
    deleteUser: (userId) => pb.collection("users").delete(userId),
    deleteSession: (sessionId) => pb.collection("invoice_demo_sessions").delete(sessionId),
    countRecentSessions: async (ipHash, sincePb) => {
      const recent = await pb.collection("invoice_demo_sessions").getList(1, 1, {
        filter: pb.filter("ip_hash = {:h} && created >= {:s}", { h: ipHash, s: sincePb }),
      });
      return recent.totalItems;
    },
    countActiveSessions: async (nowPb) => {
      const active = await pb.collection("invoice_demo_sessions").getList(1, 1, {
        filter: pb.filter("expires_at > {:now} && claimed = false", { now: nowPb }),
      });
      return active.totalItems;
    },
    createDemoUser: (data) => pb.collection("users").create(data),
    createDemoSession: (data) => pb.collection("invoice_demo_sessions").create(data),
    createClientsBatch: async (rows) => {
      const cb = pb.createBatch();
      for (const r of rows) cb.collection("clients").create(r);
      const created = await cb.send();
      return created.map((item) => (item.body as { id: string }).id);
    },
    updateUserCounter: (userId, counter) => pb.collection("users").update(userId, { invoice_counter: counter }),
    createInvoicesBatch: async (rows) => {
      const b = pb.createBatch();
      for (const r of rows) b.collection("invoices").create(r);
      const created = await b.send();
      return created.map((item) => (item.body as { id: string }).id);
    },
    createDetailsBatch: async (rows) => {
      const b = pb.createBatch();
      for (const [col, r] of rows) b.collection(col).create(r);
      await b.send();
    },
    updateSessionSim: (sessionId, sim) => pb.collection("invoice_demo_sessions").update(sessionId, { sim }),
    authenticate: async (email, password) => {
      const auth = await new PocketBase(process.env.NEXT_PUBLIC_PB_URL!).collection("users").authWithPassword(email, password);
      return { token: auth.token, record: auth.record };
    },
    ensureTenant,
    warmInsights: (userId) => getInsights(userId),
    getSession: async (userId) => {
      try {
        return (await pb.collection("invoice_demo_sessions").getFirstListItem(
          pb.filter("user_id = {:u} && claimed = false", { u: userId }),
        )) as unknown as DemoSessionRecord;
      } catch {
        return null;
      }
    },
    updateUserClaim: (userId, data) => pb.collection("users").update(userId, data),
    listSimulatedClients: (userId) =>
      pb.collection("clients").getFullList({ filter: pb.filter('user = {:u} && source = "simulated"', { u: userId }), fields: "id" }),
    listUserInvoicesForClaim: async (userId) =>
      (await pb.collection("invoices").getFullList({ filter: pb.filter("user = {:u}", { u: userId }), fields: "id,client,source" })) as unknown as Array<{ id: string; client: string; source?: string }>,
    deleteClient: (clientId) => pb.collection("clients").delete(clientId),
    deleteInvoice: (invoiceId) => pb.collection("invoices").delete(invoiceId),
    listUserBriefIds: async (userId) =>
      (await pb.collection("invoice_briefs").getFullList({ filter: pb.filter("user = {:u}", { u: userId }), fields: "id" })).map((b) => b.id),
    deleteBrief: (briefId) => pb.collection("invoice_briefs").delete(briefId),
    markSessionClaimed: (sessionId) => pb.collection("invoice_demo_sessions").update(sessionId, { claimed: true }),
    invalidateInsights,
  };
}

export async function createSandbox(ip: string) {
  const pb = await createPBAdminClient();
  return createSandboxWithStore(ip, makeStore(pb), {
    isProd: process.env.NODE_ENV === "production",
  });
}

/** Delete expired sandboxes. Deleting the user cascades to clients, invoices, items, messages and briefs. */
export async function cleanupExpired(pb?: PocketBase) {
  pb ??= await createPBAdminClient();
  const store = makeStore(pb);
  return cleanupExpiredWithDeps(store);
}

export async function getSession(userId: string) {
  const pb = await createPBAdminClient();
  try {
    return await pb.collection("invoice_demo_sessions").getFirstListItem(pb.filter("user_id = {:u} && claimed = false", { u: userId }));
  } catch {
    return null;
  }
}

/** "Keep this account": a real login, simulated clients and invoices cleared, the visitor's own work kept. */
export async function claimSandbox(userId: string, email: string, password: string, businessName: string) {
  const pb = await createPBAdminClient();
  return claimSandboxWithStore(userId, email, password, businessName, makeStore(pb));
}
