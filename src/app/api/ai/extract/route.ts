import { NextResponse, type NextRequest } from "next/server";
import { asOwner, body, fail } from "@/lib/api";
import { handleAiExtract } from "@/lib/ai-handlers";
import { listClients } from "@/lib/data";
import { ai } from "@/lib/ai/client";
import { ensureTenant } from "@/lib/ai/tenant";
import { clientIp, rateLimit } from "@/lib/rate-limit";

/** "Bill Sneha for 3 reels at 4.5k each" (or a photo of a handwritten bill) -> a checked invoice draft. */
export async function POST(req: NextRequest) {
  return asOwner(async (owner) => {
    const result = await handleAiExtract(owner, await body(req), clientIp(req), {
      rateLimit,
      ensureTenant,
      extract: ai.extract,
      listClients,
    });
    return result.ok ? NextResponse.json(result.body, { status: result.status }) : fail(result.error, result.status);
  });
}
