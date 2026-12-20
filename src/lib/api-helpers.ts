import type { Profile } from "./types.ts";

export async function parseJsonBody(readJson: () => Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    const b = await readJson();
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function resolveAppUrl(configuredUrl: string | undefined, origin: string): string {
  return configuredUrl?.replace(/\/$/, "") || origin;
}

export interface AsOwnerOpts {
  getOwner: () => Promise<Profile | null>;
  isInputError: (err: unknown) => boolean;
  fail: (error: string, status?: number) => Response;
  onError?: (err: unknown) => void;
}

/**
 * Runs an owner-only handler with injected auth/error boundaries so route
 * authorization and error masking can be unit-tested without Next/PocketBase.
 */
export async function runAsOwner(
  fn: (owner: Profile) => Promise<Response>,
  opts: AsOwnerOpts,
): Promise<Response> {
  const owner = await opts.getOwner();
  if (!owner) return opts.fail("Please sign in again.", 401);
  try {
    return await fn(owner);
  } catch (err) {
    if (opts.isInputError(err)) {
      const msg = err instanceof Error ? err.message : "Invalid input.";
      return opts.fail(msg);
    }
    (opts.onError ?? console.error)(err);
    return opts.fail("Something went wrong. Please try again.", 500);
  }
}
