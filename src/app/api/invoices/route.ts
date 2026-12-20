import { NextResponse, type NextRequest } from "next/server";
import { createInvoice, listInvoices } from "@/lib/data";
import { asOwner, body, fail } from "@/lib/api";
import { createOwnerInvoice, listOwnerInvoices } from "@/lib/invoice-workflow";

export async function GET() {
  return asOwner(async (owner) => {
    const result = await listOwnerInvoices(owner, { listInvoices });
    return result.ok ? NextResponse.json(result.body, { status: result.status }) : fail(result.error, result.status);
  });
}

/** Create a draft, or a sent invoice when `send` is true (the client then gets it on WhatsApp). */
export async function POST(req: NextRequest) {
  return asOwner(async (owner) => {
    const result = await createOwnerInvoice(owner, await body(req), { createInvoice });
    return result.ok ? NextResponse.json(result.body, { status: result.status }) : fail(result.error, result.status);
  });
}
