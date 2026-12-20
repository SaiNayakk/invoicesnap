import { NextResponse, type NextRequest } from "next/server";
import { asOwner, body, fail } from "@/lib/api";
import { claimSandbox } from "@/lib/demo/sandbox";
import { handleDemoClaim, isClaimRateLimited } from "@/lib/demo/handlers";
import { setAuthCookie } from "@/lib/auth-cookie";
import { clientIp, rateLimit } from "@/lib/rate-limit";

/** "Keep this account": the sandbox becomes the visitor's real account. */
export async function POST(req: NextRequest) {
  if (isClaimRateLimited(clientIp(req), rateLimit)) return fail("Too many attempts", 429);
  return asOwner(async (owner) => {
    const result = await handleDemoClaim(owner, await body(req), { claimSandbox });
    if (!result.ok) return fail(result.error, result.status);
    const res = NextResponse.json({ ok: true });
    setAuthCookie(res, result.body.auth.token, result.body.auth.record);
    return res;
  });
}
