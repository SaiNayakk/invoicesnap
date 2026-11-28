import { NextResponse, type NextRequest } from "next/server";
import PocketBase from "pocketbase";
import { setAuthCookie } from "@/lib/auth-cookie";
import { handleRegister } from "@/lib/auth-handlers";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { body, fail } from "@/lib/api";

export async function POST(req: NextRequest) {
  const b = await body(req);
  const pb = new PocketBase(process.env.NEXT_PUBLIC_PB_URL!);
  const result = await handleRegister(b, clientIp(req), {
    rateLimit,
    createUser: (data) => pb.collection("users").create(data),
    authenticate: async (email, password) => {
      const auth = await pb.collection("users").authWithPassword(email, password);
      return { token: auth.token, record: auth.record };
    },
  });
  if (!result.ok) return fail(result.error, result.status);
  const res = NextResponse.json({ ok: true }, { status: result.status });
  setAuthCookie(res, result.auth.token, result.auth.record);
  return res;
}
