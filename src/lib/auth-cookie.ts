import type { NextResponse } from "next/server";
import { AUTH_COOKIE_NAME, authCookieOptions, authCookieValue } from "@/lib/auth-handlers";

/** Same cookie the login route sets, so a demo visitor uses the real, unmodified dashboard. */
export function setAuthCookie(res: NextResponse, token: string, record: unknown, maxAgeSeconds = 60 * 60 * 24 * 30) {
  res.cookies.set(
    AUTH_COOKIE_NAME,
    authCookieValue(token, record),
    authCookieOptions(process.env.NODE_ENV === "production", maxAgeSeconds),
  );
}
