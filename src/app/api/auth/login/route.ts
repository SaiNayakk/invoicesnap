import { NextResponse, type NextRequest } from "next/server";
import PocketBase from "pocketbase";
import { setAuthCookie } from "@/lib/auth-cookie";
import { handleLogin } from "@/lib/auth-handlers";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { body, fail } from "@/lib/api";

export async function POST(req: NextRequest) {
  const b = await body(req);
  const result = await handleLogin(b, clientIp(req), {
    rateLimit,
    authenticate: async (email, password) => {
      const pb = new PocketBase(process.env.NEXT_PUBLIC_PB_URL!);
      const auth = await pb.collection("users").authWithPassword(email, password);
      return { token: auth.token, record: auth.record };
    },
  });
  if (!result.ok) return fail(result.error, result.status);
  const res = NextResponse.json({ ok: true });
  setAuthCookie(res, result.auth.token, result.auth.record);
  return res;
}
