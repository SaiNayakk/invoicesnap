import { NextResponse, type NextRequest } from "next/server";
import { asOwner, fail } from "@/lib/api";
import { handleBriefGet, handleBriefPost } from "@/lib/ai-handlers";
import { listClients, listInvoices } from "@/lib/data";
import { getInsights } from "@/lib/ai/insights";
import { getBrief } from "@/lib/ai/brief";
import { ensureTenant } from "@/lib/ai/tenant";
import { clientIp, rateLimit } from "@/lib/rate-limit";

async function load(userId: string) {
  const [ins, invoices, clients] = await Promise.all([getInsights(userId), listInvoices(userId), listClients(userId)]);
  return { ins, invoices, clients };
}

/** The stored summary if the numbers haven't changed, else just the facts. Never calls the model. */
export async function GET() {
  return asOwner(async (owner) => {
    const result = await handleBriefGet(owner, { load, getBrief });
    return result.ok ? NextResponse.json(result.body, { status: result.status }) : fail(result.error, result.status);
  });
}

/** Writes the summary (one model call), unless an identical set of facts was already summarised. */
export async function POST(req: NextRequest) {
  return asOwner(async (owner) => {
    const result = await handleBriefPost(owner, clientIp(req), { load, getBrief, rateLimit, ensureTenant });
    return result.ok ? NextResponse.json(result.body, { status: result.status }) : fail(result.error, result.status);
  });
}
