import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clampDueDate,
  computeShownInvoicesTotal,
  topClientBarPercent,
  validateInvoiceForm,
} from "../src/lib/invoice-form.ts";

test("clampDueDate ensures due date is never before invoice date", () => {
  assert.equal(clampDueDate("2026-10-10", "2026-10-05"), "2026-10-10");
  assert.equal(clampDueDate("2026-10-10", "2026-10-10"), "2026-10-10");
  assert.equal(clampDueDate("2026-10-10", "2026-10-20"), "2026-10-20");
  assert.equal(clampDueDate("2026-10-10", ""), "2026-10-10");
});

test("validateInvoiceForm rejects empty lines, zero totals, and invalid due dates", () => {
  assert.equal(
    validateInvoiceForm({
      hasClient: false,
      invoiceDate: "2026-10-10",
      dueDate: "2026-10-17",
      lines: [{ description: "Design", quantity: 1, rate: 5000 }],
      total: 5000,
    }),
    "Please choose or add a client.",
  );

  assert.equal(
    validateInvoiceForm({
      hasClient: true,
      invoiceDate: "2026-10-10",
      dueDate: "2026-10-09",
      lines: [{ description: "Design", quantity: 1, rate: 5000 }],
      total: 5000,
    }),
    "Due date can't be before the invoice date.",
  );

  assert.equal(
    validateInvoiceForm({
      hasClient: true,
      invoiceDate: "2026-10-10",
      dueDate: "2026-10-17",
      lines: [{ description: "", quantity: 1, rate: 0 }],
      total: 0,
    }),
    "Add at least one line item.",
  );

  assert.equal(
    validateInvoiceForm({
      hasClient: true,
      invoiceDate: "2026-10-10",
      dueDate: "2026-10-17",
      lines: [{ description: "Free item", quantity: 1, rate: 0 }],
      total: 0,
    }),
    "Invoice total must be greater than ₹0.",
  );

  assert.equal(
    validateInvoiceForm({
      hasClient: true,
      invoiceDate: "2026-10-10",
      dueDate: "2026-10-17",
      lines: [{ description: "Design", quantity: 2, rate: 2500 }],
      total: 5000,
    }),
    null,
  );
});

test("computeShownInvoicesTotal excludes drafts and cancelled invoices in all view", () => {
  const rows = [
    { status: "sent" as const, total: 1000 },
    { status: "overdue" as const, total: 2000 },
    { status: "payment_pending" as const, total: 500 },
    { status: "paid" as const, total: 3000 },
    { status: "draft" as const, total: 9000 },
    { status: "cancelled" as const, total: 4000 },
  ];
  assert.equal(computeShownInvoicesTotal(rows, "all"), 6500);
  assert.equal(
    computeShownInvoicesTotal(rows.filter((r) => r.status === "draft"), "draft"),
    9000,
  );
});

test("topClientBarPercent guards zero and negative denominators", () => {
  assert.equal(topClientBarPercent(0, 0), 0);
  assert.equal(topClientBarPercent(100, 0), 0);
  assert.equal(topClientBarPercent(50, 200), 25);
  assert.equal(topClientBarPercent(300, 200), 100);
});
