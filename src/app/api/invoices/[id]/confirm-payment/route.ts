import { NextResponse, type NextRequest } from "next/server";
import { getInvoice, logMessage, setStatus } from "@/lib/data";
import { asOwner, fail } from "@/lib/api";
import { confirmInvoicePayment } from "@/lib/invoice-workflow";

type Params = { params: Promise<{ id: string }> };

/** The owner saw the money arrive. Works whether or not the client tapped "I've paid". */
export async function POST(_req: NextRequest, { params }: Params) {
  return asOwner(async (owner) => {
    const result = await confirmInvoicePayment(owner, (await params).id, {
      getInvoice,
      setStatus,
      logMessage,
    });
    return result.ok ? NextResponse.json(result.body, { status: result.status }) : fail(result.error, result.status);
  });
}
