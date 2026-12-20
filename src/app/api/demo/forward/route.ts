import { NextResponse } from "next/server";
import { asOwner, fail } from "@/lib/api";
import { fastForward } from "@/lib/demo/forward";
import { handleDemoForward } from "@/lib/demo/handlers";
import { rateLimit } from "@/lib/rate-limit";

/** Demo only: a week passes. Returns what the models predicted and what actually happened. */
export async function POST() {
  return asOwner(async (owner) => {
    const result = await handleDemoForward(owner, { rateLimit, fastForward });
    return result.ok ? NextResponse.json(result.body, { status: result.status }) : fail(result.error, result.status);
  });
}
