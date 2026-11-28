import { NextResponse, type NextRequest } from "next/server";
import { createPBAdminClient } from "@/lib/pb/server";
import { invalidateInsights } from "@/lib/ai/insights";
import { claimInvoicePayment } from "@/lib/invoice-workflow";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import type { Invoice } from "@/lib/types";

type Params = { params: Promise<{ id: string }> };

/** The client tapped "I've paid". The owner still confirms once the money shows up. */
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  const pb = await createPBAdminClient();
  const result = await claimInvoicePayment(id, clientIp(req), {
    rateLimit,
    getInvoiceById: async (invoiceId) => (await pb.collection("invoices").getOne(invoiceId)) as unknown as Invoice,
    markPending: async (invoiceId, claimedAt) => {
      await pb.collection("invoices").update(invoiceId, { status: "payment_pending", claimed_at: claimedAt });
    },
    invalidateInsights,
    getOwnerEmail: async (userId) => {
      const owner = await pb.collection("users").getOne(userId, { fields: "email" });
      return String(owner.email);
    },
    createDemoReply: (data) => pb.collection("invoice_messages").create(data),
  });
  return result.ok
    ? NextResponse.json(result.body, { status: result.status })
    : NextResponse.json({ error: result.error }, { status: result.status });
}
