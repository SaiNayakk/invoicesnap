import { validateGstin } from "./gst.ts";
import type { ActionResult } from "./invoice-workflow.ts";
import type { Profile } from "./types.ts";
import { PROFILE_FIELDS, PROFILE_LIMITS } from "./validation.ts";

export interface UpdateProfileDeps {
  updateUser: (userId: string, patch: Record<string, string | number>) => Promise<unknown>;
}

export async function updateOwnerProfile(
  owner: Profile,
  body: Record<string, unknown>,
  deps: UpdateProfileDeps,
): Promise<ActionResult<{ ok: true }>> {
  const patch: Record<string, string | number> = {};
  for (const field of PROFILE_FIELDS) {
    if (!(field in body)) continue;
    if (field === "default_due_days") {
      const raw = body[field];
      // Number("") and Number(null) are 0, so an emptied field would silently save 0 days.
      const n = typeof raw === "number" || (typeof raw === "string" && raw.trim() !== "") ? Number(raw) : Number.NaN;
      if (!Number.isInteger(n) || n < 0 || n > 120) {
        return { ok: false, status: 400, error: "Payment terms must be 0 to 120 days." };
      }
      patch[field] = n;
    } else {
      patch[field] = typeof body[field] === "string" ? (body[field] as string).trim().slice(0, PROFILE_LIMITS[field]) : "";
    }
  }
  if (typeof patch.gst_number === "string" && patch.gst_number) {
    patch.gst_number = patch.gst_number.toUpperCase();
    const gst = validateGstin(patch.gst_number);
    if (!gst.ok) return { ok: false, status: 400, error: `GSTIN: ${gst.error}` };
    patch.state ||= gst.state;
  }
  if (patch.upi_id && !/^[\w.-]{2,}@[a-z]{2,}$/i.test(String(patch.upi_id))) {
    return { ok: false, status: 400, error: "A UPI ID looks like name@bank." };
  }
  if (patch.invoice_prefix !== undefined) {
    if (!/^[A-Z0-9]{1,10}$/i.test(String(patch.invoice_prefix))) {
      return { ok: false, status: 400, error: "Use letters and numbers for the invoice prefix." };
    }
    patch.invoice_prefix = String(patch.invoice_prefix).toUpperCase();
  }
  await deps.updateUser(owner.id, patch);
  return { ok: true, status: 200, body: { ok: true } };
}
