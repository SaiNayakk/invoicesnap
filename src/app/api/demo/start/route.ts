import { NextResponse, type NextRequest } from "next/server";
import { createSandbox } from "@/lib/demo/sandbox";
import { handleDemoStart } from "@/lib/demo/handlers";
import { setAuthCookie } from "@/lib/auth-cookie";
import { clientIp, rateLimit } from "@/lib/rate-limit";

/** Creates a private live sandbox and signs the visitor in as its owner. */
export async function POST(req: NextRequest) {
  const result = await handleDemoStart(clientIp(req), {
    isProduction: process.env.NODE_ENV === "production",
    rateLimit,
    createSandbox,
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  const res = NextResponse.json({ expiresAt: result.body.expiresAt });
  setAuthCookie(res, result.body.auth.token, result.body.auth.record, result.body.maxAgeSeconds);
  return res;
}
