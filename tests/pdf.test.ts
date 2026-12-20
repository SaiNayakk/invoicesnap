import { test } from "node:test";
import assert from "node:assert/strict";
import { runAsOwner } from "../src/lib/api-helpers.ts";
import { buildInvoicePdfData, handleInvoicePdf, pdfFilename } from "../src/lib/pdf-handlers.ts";
import type { OwnedInvoiceRecord } from "../src/lib/invoice-workflow.ts";
import type { Client, Invoice, InvoiceItem, Profile } from "../src/lib/types.ts";

function makeOwner(overrides: Partial<Profile> = {}): Profile {
  return {
    id: "owner1234567890",
    email: "priya@studio.in",
    business_name: "Studio Priya",
    address: "14 Church St",
    city: "Bengaluru",
    state: "Karnataka",
    pincode: "560001",
    phone: "9876543210",
    gst_number: "29AAQFN4821K1Z5",
    pan_number: "AAQFN4821K",
    upi_id: "priya@upi",
    bank_name: "HDFC Bank",
    bank_account_number: "1234567890",
    bank_ifsc: "HDFC0001234",
    invoice_prefix: "INV",
    invoice_counter: 1,
    default_due_days: 15,
    plan: "free",
    ...overrides,
  };
}

function makeClient(): Client {
  return {
    id: "client123456789",
    user: "owner1234567890",
    name: "Sneha Reddy",
    phone: "9731066778",
    email: "sneha@example.com",
    address: "",
    city: "Bengaluru",
    state: "Karnataka",
    pincode: "",
    gst_number: "",
    notes: "",
    created: "2026-09-01T00:00:00Z",
  };
}

function makeInvoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: "inv123456789012",
    user: "owner1234567890",
    client: "client123456789",
    invoice_number: "INV-2026-001",
    status: "sent",
    invoice_date: "2026-09-01",
    due_date: "2026-09-16",
    subtotal: 10000,
    gst_rate: 18,
    cgst_amount: 900,
    sgst_amount: 900,
    igst_amount: 0,
    gst_amount: 1800,
    total: 11800,
    supply_type: "intra",
    notes: "Note",
    terms: "Terms",
    sent_at: "2026-09-01T10:00:00Z",
    paid_at: "",
    claimed_at: "",
    reminder_count: 0,
    last_reminder_at: "",
    created: "2026-09-01T10:00:00Z",
    ...overrides,
  };
}

function makeItems(): InvoiceItem[] {
  return [
    {
      id: "item12345678901",
      invoice: "inv123456789012",
      description: "Design work",
      hsn_sac: "998391",
      quantity: 1,
      rate: 10000,
      amount: 10000,
      sort_order: 0,
    },
  ];
}

function makeOwned(invOverrides: Partial<Invoice> = {}): OwnedInvoiceRecord {
  return {
    invoice: makeInvoice(invOverrides),
    client: makeClient(),
    items: makeItems(),
    messages: [],
  };
}

test("pdfFilename strips unsafe characters and prevents header/path injection", () => {
  assert.equal(pdfFilename("INV-2026-001"), "INV-2026-001.pdf");
  assert.equal(pdfFilename('../evil"\r\n/INV_99'), "evilINV_99.pdf");
});

test("buildInvoicePdfData maps owner profile and falls back empty business_name", () => {
  const data = buildInvoicePdfData(makeOwner({ business_name: "" }), makeOwned());
  assert.equal(data.profile.business_name, "Your Business");
  assert.equal(data.profile.upi_id, "priya@upi");
  assert.equal(data.items.length, 1);
  assert.equal(data.client.name, "Sneha Reddy");
});

test("handleInvoicePdf enforces auth, ownership, and returns PDF download headers", async () => {
  const unauth = await runAsOwner(async () => Response.json({ ok: true }), {
    getOwner: async () => null,
    isInputError: () => false,
    fail: (error, status = 400) => Response.json({ error }, { status }),
  });
  assert.equal(unauth.status, 401);

  const ownerA = makeOwner({ id: "ownerA123456789" });
  const otherRecord = makeOwned({ user: "ownerB123456789" });
  let rendered = false;
  const notOwned = await handleInvoicePdf(ownerA, "inv123456789012", {
    getInvoice: async (userId) => (otherRecord.invoice.user === userId ? otherRecord : null),
    renderPdf: async () => {
      rendered = true;
      return new Uint8Array([1, 2, 3]);
    },
  });
  assert.deepEqual(notOwned, { ok: false, status: 404, error: "Not found" });
  assert.equal(rendered, false);

  const owner = makeOwner();
  let capturedBiz = "";
  const ok = await handleInvoicePdf(owner, "inv123456789012", {
    getInvoice: async () => makeOwned({ invoice_number: "NLS/2026-007" }),
    renderPdf: async (data) => {
      capturedBiz = data.profile.business_name;
      return new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    },
  });
  assert.equal(capturedBiz, "Studio Priya");
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.deepEqual(ok.body.headers, {
      "Content-Type": "application/pdf",
      "Content-Disposition": 'attachment; filename="NLS2026-007.pdf"',
      "Cache-Control": "no-store",
    });
    assert.deepEqual(Array.from(ok.body.pdf), [0x25, 0x50, 0x44, 0x46]);
  }
});
