import { GST_STATES, validateGstin } from "./gst.ts";
import type { InvoiceStatus } from "./types.ts";

export interface Gstr1InvoiceInput {
  invoice_number: string;
  invoice_date: string;
  status: InvoiceStatus;
  subtotal: number;
  gst_rate: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total: number;
  supply_type: "intra" | "inter";
  client: string;
}

export interface Gstr1ClientInput {
  id: string;
  name?: string;
  gst_number: string;
  state: string;
}

export interface Gstr1B2BRow {
  gstin: string;
  invoiceNumber: string;
  invoiceDate: string;
  invoiceValue: string;
  placeOfSupply: string;
  rate: string;
  taxableValue: string;
  igst: string;
  cgst: string;
  sgst: string;
}

export const GSTR1_B2B_HEADERS = [
  "GSTIN/UIN of Recipient",
  "Invoice Number",
  "Invoice Date",
  "Invoice Value",
  "Place Of Supply",
  "Rate",
  "Taxable Value",
  "IGST Amount",
  "CGST Amount",
  "SGST Amount",
] as const;

const STATE_CODE_BY_NAME = new Map(
  Object.entries(GST_STATES).map(([code, name]) => [name.toLowerCase(), `${code}-${name}`]),
);

/** Escapes one CSV field per RFC 4180 (quotes fields with commas, quotes, or newlines). */
export function escapeCsvCell(value: string | number | null | undefined): string {
  const s = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** Formats an INR amount as a plain decimal string with 2 decimal places. */
export function formatInrCsv(amount: number): string {
  if (!Number.isFinite(amount)) return "0.00";
  const rounded = Math.round(amount * 100) / 100;
  return (Math.abs(rounded) < 0.005 ? 0 : rounded).toFixed(2);
}

/** Converts YYYY-MM-DD to DD-MM-YYYY for GSTR-1 CSV rows. */
export function formatGstr1Date(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!m) return isoDate;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

/** Formats Place of Supply as "<code>-<State>" when known, falling back to the raw state name. */
export function resolvePlaceOfSupply(gstin: string | null | undefined, fallbackState?: string | null): string {
  const cleanedGstin = gstin?.trim().toUpperCase() ?? "";
  if (cleanedGstin.length >= 2) {
    const code = cleanedGstin.slice(0, 2);
    const stateName = GST_STATES[code];
    if (stateName) return `${code}-${stateName}`;
  }
  const checked = cleanedGstin ? validateGstin(cleanedGstin) : null;
  if (checked?.ok) {
    return STATE_CODE_BY_NAME.get(checked.state.toLowerCase()) ?? checked.state;
  }
  const trimmedState = fallbackState?.trim() ?? "";
  if (!trimmedState) return "";
  return STATE_CODE_BY_NAME.get(trimmedState.toLowerCase()) ?? trimmedState;
}

/** Builds GSTR-1 B2B rows for issued (non-draft, non-cancelled) invoices in the given YYYY-MM month. */
export function buildGstr1B2BRows(input: {
  month: string;
  invoices: Gstr1InvoiceInput[];
  clients: Gstr1ClientInput[];
}): Gstr1B2BRow[] {
  const month = input.month.trim();
  const clientById = new Map(input.clients.map((c) => [c.id, c]));

  const filtered = input.invoices
    .filter((inv) => {
      if (inv.status === "draft" || inv.status === "cancelled") return false;
      if (!month || !inv.invoice_date.startsWith(month)) return false;
      const client = clientById.get(inv.client);
      return Boolean(client?.gst_number?.trim());
    })
    .slice()
    .sort((a, b) => a.invoice_date.localeCompare(b.invoice_date) || a.invoice_number.localeCompare(b.invoice_number));

  return filtered.map((inv) => {
    const client = clientById.get(inv.client)!;
    const gstin = client.gst_number.trim().toUpperCase();
    const isInter = inv.supply_type === "inter";
    const igst = isInter ? (inv.igst_amount || 0) : 0;
    const cgst = isInter ? 0 : (inv.cgst_amount || 0);
    const sgst = isInter ? 0 : (inv.sgst_amount || 0);

    return {
      gstin,
      invoiceNumber: inv.invoice_number,
      invoiceDate: formatGstr1Date(inv.invoice_date),
      invoiceValue: formatInrCsv(inv.total),
      placeOfSupply: resolvePlaceOfSupply(gstin, client.state),
      rate: String(inv.gst_rate ?? 0),
      taxableValue: formatInrCsv(inv.subtotal),
      igst: formatInrCsv(igst),
      cgst: formatInrCsv(cgst),
      sgst: formatInrCsv(sgst),
    };
  });
}

/** Generates a complete GSTR-1 B2B CSV string for the chosen YYYY-MM month. */
export function buildGstr1Csv(input: {
  month: string;
  invoices: Gstr1InvoiceInput[];
  clients: Gstr1ClientInput[];
}): { csv: string; rowCount: number } {
  const rows = buildGstr1B2BRows(input);
  const lines = [
    GSTR1_B2B_HEADERS.map(escapeCsvCell).join(","),
    ...rows.map((r) =>
      [
        r.gstin,
        r.invoiceNumber,
        r.invoiceDate,
        r.invoiceValue,
        r.placeOfSupply,
        r.rate,
        r.taxableValue,
        r.igst,
        r.cgst,
        r.sgst,
      ]
        .map(escapeCsvCell)
        .join(","),
    ),
  ];
  return { csv: lines.join("\n"), rowCount: rows.length };
}
