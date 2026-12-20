import { todayIST } from "./dates.ts";
import { greetName } from "./messages.ts";
import { formatCurrency } from "./utils.ts";
import type { Client, Invoice, InvoiceStatus, Profile } from "./types.ts";

/** Demo sandbox accounts use this reserved domain; their "WhatsApp" messages go to the demo phone instead. */
export const DEMO_EMAIL_DOMAIN = "demo.invoicesnap.invalid";

export const isDemoUser = (p: Pick<Profile, "email">) => p.email.endsWith(`@${DEMO_EMAIL_DOMAIN}`);

/** AI-service tenant for a user. PocketBase ids are 15 lowercase alphanumerics, a valid slug as-is. */
export const tenantOf = (userId: string) => `u-${userId}`;

/** A sent invoice past its due date is overdue, whatever the stored status says. */
export function effectiveStatus(inv: Pick<Invoice, "status" | "due_date">, today = todayIST()): InvoiceStatus {
  return inv.status === "sent" && inv.due_date < today ? "overdue" : inv.status;
}

export function isValidRecordId(id: string): boolean {
  return /^[a-z0-9]{15}$/.test(id);
}

export function thankYouMessage(
  invoice: Pick<Invoice, "total" | "invoice_number">,
  client: Pick<Client, "name" | "gst_number">,
  owner: Pick<Profile, "business_name">,
): string {
  return `Received ${formatCurrency(invoice.total)} for ${invoice.invoice_number}. Thank you, ${greetName(client.name, client.gst_number)}!\n\n${owner.business_name || ""}`.trim();
}
