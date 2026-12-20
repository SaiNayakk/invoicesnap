import { addDays, todayIST } from "./dates.ts";
import { computeTotals, GST_SLABS, supplyType, type LineInput } from "./gst.ts";
import type { Source } from "./types.ts";

export class InputError extends Error {}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export interface CleanedClient {
  name: string;
  phone: string;
  email: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
  gst_number: string;
  notes: string;
}

export function cleanClient(body: Record<string, unknown>): CleanedClient {
  const name = str(body.name, 80);
  if (!name) throw new InputError("Please enter the client's name.");
  const phone = str(body.phone, 20).replace(/[^\d+]/g, "");
  if (phone && phone.replace(/\D/g, "").length < 10) throw new InputError("Phone numbers need 10 digits.");
  const email = str(body.email, 120).toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new InputError("That email doesn't look right.");
  return {
    name,
    phone,
    email,
    address: str(body.address, 200),
    city: str(body.city, 60),
    state: str(body.state, 60),
    pincode: str(body.pincode, 10),
    gst_number: str(body.gst_number, 15).toUpperCase(),
    notes: str(body.notes, 500),
  };
}

export interface InvoiceInput {
  client: string;
  items: LineInput[];
  gst_rate: number;
  invoice_date: string;
  due_date: string;
  notes: string;
  terms: string;
  source: Source;
}

export function cleanInvoice(body: Record<string, unknown>, today = todayIST()): InvoiceInput {
  const client = str(body.client, 20);
  if (!/^[a-z0-9]{15}$/.test(client)) throw new InputError("Please choose a client.");
  const raw = Array.isArray(body.items) ? body.items.slice(0, 50) : [];
  const items = raw
    .map((it: Record<string, unknown>) => ({
      description: str(it?.description, 120),
      hsn_sac: str(it?.hsn_sac, 10).replace(/\D/g, ""),
      quantity: Number(it?.quantity),
      rate: Number(it?.rate),
    }))
    .filter((it) => it.description || it.rate);
  if (!items.length) throw new InputError("Add at least one line item.");
  for (const it of items) {
    if (!it.description) throw new InputError("Every line needs a description.");
    if (!(it.quantity > 0 && it.quantity <= 100_000)) throw new InputError(`Check the quantity for "${it.description}".`);
    if (!(it.rate >= 0 && it.rate <= 10_000_000)) throw new InputError(`Check the rate for "${it.description}".`);
  }
  const gst = Number(body.gst_rate ?? 0);
  if (!(GST_SLABS as readonly number[]).includes(gst)) throw new InputError("GST must be 0, 5, 12, 18 or 28%.");
  const isDate = (d: unknown): d is string =>
    typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
  const invoiceDate = isDate(body.invoice_date) ? body.invoice_date : today;
  const dueDate = isDate(body.due_date) ? body.due_date : addDays(invoiceDate, 15);
  if (dueDate < invoiceDate) throw new InputError("The due date can't be before the invoice date.");
  const source = body.source === "ai" ? "ai" : "manual";
  return {
    client,
    items,
    gst_rate: gst,
    invoice_date: invoiceDate,
    due_date: dueDate,
    notes: str(body.notes, 500),
    terms: str(body.terms, 500),
    source,
  };
}

/** Profile fields a user may edit. Plan, counter and email are not among them. */
export const PROFILE_FIELDS = [
  "business_name", "address", "city", "state", "pincode", "phone", "gst_number", "pan_number", "upi_id",
  "bank_name", "bank_account_number", "bank_ifsc", "invoice_prefix", "default_due_days",
] as const;

export const PROFILE_LIMITS: Record<string, number> = {
  business_name: 80,
  address: 200,
  city: 60,
  state: 60,
  pincode: 10,
  phone: 20,
  gst_number: 15,
  pan_number: 10,
  upi_id: 60,
  bank_name: 60,
  bank_account_number: 30,
  bank_ifsc: 11,
  invoice_prefix: 10,
};

export { computeTotals, supplyType };
