import { NextResponse, type NextRequest } from "next/server";
import { getOwner } from "@/lib/owner";
import { InputError } from "@/lib/data";
import { parseJsonBody, resolveAppUrl, runAsOwner } from "@/lib/api-helpers";
import type { Profile } from "@/lib/types";

export const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function body(req: NextRequest): Promise<Record<string, unknown>> {
  return parseJsonBody(() => req.json());
}

/**
 * Runs an owner-only handler. Errors meant for the user (InputError) are shown;
 * anything else is logged and replaced with a generic message, so internals
 * (PocketBase errors, stack traces) never reach the browser.
 */
export async function asOwner(fn: (owner: Profile) => Promise<Response>): Promise<Response> {
  return runAsOwner(fn, {
    getOwner,
    isInputError: (err) => err instanceof InputError,
    fail,
  });
}

/** Absolute base URL for links sent to clients: the configured app URL, else this request's origin. */
export function appUrl(req: NextRequest): string {
  return resolveAppUrl(process.env.NEXT_PUBLIC_APP_URL, req.nextUrl.origin);
}
