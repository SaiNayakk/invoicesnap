import { NextResponse, type NextRequest } from "next/server";
import { createPBAdminClient } from "@/lib/pb/server";
import { getPublicPayInvoice } from "@/lib/invoice-workflow";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import type { Invoice, InvoiceItem } from "@/lib/types";

type Params = { params: Promise<{ id: string }> };

/** Public: what a client needs to pay one invoice. The 15-character id in the link is the only key. */
export async function GET(req: NextRequest, { params }: Params) {
  const { id } = await params;
  const result = await getPublicPayInvoice(id, clientIp(req), {
    rateLimit,
    loadPayData: async (invoiceId) => {
      const pb = await createPBAdminClient();
      const inv = (await pb.collection("invoices").getOne(invoiceId)) as unknown as Invoice;
      const [user, client, items] = await Promise.all([
        pb.collection("users").getOne(inv.user, { fields: "business_name,upi_id,city" }),
        pb.collection("clients").getOne(inv.client, { fields: "name,user" }),
        pb.collection("invoice_items").getFullList({
          filter: pb.filter("invoice = {:i}", { i: invoiceId }),
          sort: "sort_order",
          fields: "description,quantity,rate,amount",
        }),
      ]);
      return {
        invoice: inv,
        user: user as unknown as { business_name?: string; upi_id?: string; city?: string },
        client: client as unknown as { name: string; user?: string },
        items: items as unknown as Array<Pick<InvoiceItem, "description" | "quantity" | "rate" | "amount">>,
      };
    },
  });
  return result.ok
    ? NextResponse.json(result.body, { status: result.status })
    : NextResponse.json({ error: result.error }, { status: result.status });
}
