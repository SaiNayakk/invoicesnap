import { NextResponse, type NextRequest } from "next/server";
import { getInvoice, logMessage, setStatus } from "@/lib/data";
import { appUrl, asOwner, body, fail } from "@/lib/api";
import { draftReminder } from "@/lib/ai/reminders";
import { ensureTenant } from "@/lib/ai/tenant";
import { handleReminder } from "@/lib/invoice-workflow";
import { clientIp, rateLimit } from "@/lib/rate-limit";

type Params = { params: Promise<{ id: string }> };

/**
 * POST {tone?, language?}            -> a draft (AI-worded when possible, else a template)
 * POST {send: true, text}            -> records the reminder and returns the WhatsApp link
 */
export async function POST(req: NextRequest, { params }: Params) {
  return asOwner(async (owner) => {
    const result = await handleReminder(owner, (await params).id, await body(req), clientIp(req), appUrl(req), {
      getInvoice,
      setStatus,
      logMessage,
      rateLimit,
      ensureTenant,
      draftReminder,
    });
    return result.ok ? NextResponse.json(result.body, { status: result.status }) : fail(result.error, result.status);
  });
}
