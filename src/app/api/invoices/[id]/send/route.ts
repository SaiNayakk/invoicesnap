import { NextResponse, type NextRequest } from "next/server";
import { getInvoice, logMessage, setStatus } from "@/lib/data";
import { appUrl, asOwner, fail } from "@/lib/api";
import { sendInvoice } from "@/lib/invoice-workflow";

type Params = { params: Promise<{ id: string }> };

/**
 * Marks the invoice sent and returns a click-to-chat WhatsApp link with the
 * message ready to go (no WhatsApp Business account needed). Re-sending an
 * already-sent invoice just returns the link again.
 */
export async function POST(req: NextRequest, { params }: Params) {
  return asOwner(async (owner) => {
    const result = await sendInvoice(owner, (await params).id, appUrl(req), {
      getInvoice,
      setStatus,
      logMessage,
    });
    return result.ok ? NextResponse.json(result.body, { status: result.status }) : fail(result.error, result.status);
  });
}
