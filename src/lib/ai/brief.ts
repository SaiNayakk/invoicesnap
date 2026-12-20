/**
 * The money summary. Every figure is computed here and sent as a numbered
 * fact; the model picks what matters and writes 3 to 5 short bullets citing the
 * facts it used. The AI service drops any bullet with a number that isn't in
 * its cited facts. Stored per user until the underlying numbers change, so a
 * page refresh never spends a model call.
 */

import { createPBAdminClient } from "@/lib/pb/server";
import type { Client, Invoice } from "@/lib/types";
import { ai } from "./client";
import type { Insights } from "./insights";
import { briefFacts, resolveBrief, type Brief, type Fact } from "./brief-logic";

export { briefFacts, type Brief, type Fact };

export async function getBrief(opts: { userId: string; tenant: string; ins: Insights; invoices: Invoice[]; clients: Client[]; generate: boolean }): Promise<Brief> {
  const pb = await createPBAdminClient();
  return resolveBrief(opts, {
    getCached: async (userId, key) => {
      const row = await pb.collection("invoice_briefs").getFirstListItem(pb.filter("user = {:u} && key = {:k}", { u: userId, k: key }));
      return (row.content as { bullets: Brief["bullets"] }).bullets;
    },
    saveCached: async (userId, key, bullets) => {
      await pb.collection("invoice_briefs").create({ user: userId, key, content: { bullets } });
    },
    generateBrief: (tenant, facts) => ai.brief(tenant, facts),
  });
}
