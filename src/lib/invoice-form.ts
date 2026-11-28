import type { InvoiceStatus } from "./types";

export interface InvoiceLineValidationInput {
  description: string;
  quantity: number;
  rate: number;
}

/** Ensures dueDate is never earlier than invoiceDate when both are valid YYYY-MM-DD strings. */
export function clampDueDate(invoiceDate: string, dueDate: string): string {
  if (!invoiceDate) return dueDate;
  if (!dueDate || dueDate < invoiceDate) return invoiceDate;
  return dueDate;
}

/** Validates invoice builder fields before submission; returns a user-facing error or null. */
export function validateInvoiceForm(input: {
  hasClient: boolean;
  invoiceDate: string;
  dueDate: string;
  lines: InvoiceLineValidationInput[];
  total: number;
}): string | null {
  if (!input.hasClient) return "Please choose or add a client.";
  if (!input.invoiceDate || !input.dueDate || input.dueDate < input.invoiceDate) {
    return "Due date can't be before the invoice date.";
  }
  const nonEmpty = input.lines.filter((l) => l.description.trim() || l.rate > 0);
  if (nonEmpty.length === 0) return "Add at least one line item.";
  for (const l of nonEmpty) {
    if (!l.description.trim()) return "Every item needs a description.";
    if (!(l.quantity > 0)) return `Check the quantity for "${l.description.trim()}".`;
    if (l.rate < 0) return `Check the rate for "${l.description.trim()}".`;
  }
  if (!(input.total > 0)) return "Invoice total must be greater than ₹0.";
  return null;
}

/** Computes the footer total in InvoiceTable, excluding drafts and cancelled invoices from the "all" view. */
export function computeShownInvoicesTotal(
  rows: { status: InvoiceStatus; total: number }[],
  filter: "all" | "open" | "overdue" | "payment_pending" | "paid" | "draft",
): number {
  return rows
    .filter((r) => filter !== "all" || (r.status !== "draft" && r.status !== "cancelled"))
    .reduce((sum, r) => sum + r.total, 0);
}

/** Computes a client's bar width percentage safely even when topTotal is 0 or non-positive. */
export function topClientBarPercent(total: number, topTotal: number): number {
  if (!(topTotal > 0) || !(total > 0)) return 0;
  return Math.min(100, (total / topTotal) * 100);
}
