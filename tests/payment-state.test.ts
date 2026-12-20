import { test } from "node:test";
import assert from "node:assert/strict";
import { effectiveStatus, isValidRecordId, thankYouMessage } from "../src/lib/invoice-state.ts";
import {
  claimInvoicePayment,
  confirmInvoicePayment,
  getPublicPayInvoice,
  type OwnedInvoiceRecord,
  type PublicPayData,
} from "../src/lib/invoice-workflow.ts";
import type { Client, Invoice, InvoiceStatus, Message, Profile } from "../src/lib/types.ts";

const VALID_ID = "abc123def456789";

function makeOwner(overrides: Partial<Profile> = {}): Profile {
  return {
    id: "owner1234567890",
    email: "priya@studio.in",
    business_name: "Studio Priya",
    address: "",
    city: "Bengaluru",
    state: "Karnataka",
    pincode: "560001",
    phone: "9876543210",
    gst_number: "",
    pan_number: "",
    upi_id: "priya@upi",
    bank_name: "",
    bank_account_number: "",
    bank_ifsc: "",
    invoice_prefix: "INV",
    invoice_counter: 1,
    default_due_days: 15,
    plan: "free",
    ...overrides,
  };
}

function makeClient(overrides: Partial<Client> = {}): Client {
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
    ...overrides,
  };
}

function makeInvoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: VALID_ID,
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
    notes: "",
    terms: "",
    sent_at: "2026-09-01T10:00:00Z",
    paid_at: "",
    claimed_at: "",
    reminder_count: 0,
    last_reminder_at: "",
    created: "2026-09-01T10:00:00Z",
    ...overrides,
  };
}

function makeOwnedRecord(invOverrides: Partial<Invoice> = {}, clientOverrides: Partial<Client> = {}): OwnedInvoiceRecord {
  return {
    invoice: makeInvoice(invOverrides),
    client: makeClient(clientOverrides),
    items: [],
    messages: [],
  };
}

test("effectiveStatus transitions past-due sent invoices to overdue without mutating other statuses", () => {
  assert.equal(effectiveStatus({ status: "sent", due_date: "2026-09-20" }, "2026-09-20"), "sent");
  assert.equal(effectiveStatus({ status: "sent", due_date: "2026-09-19" }, "2026-09-20"), "overdue");
  for (const status of ["draft", "payment_pending", "paid", "overdue", "cancelled"] as InvoiceStatus[]) {
    assert.equal(effectiveStatus({ status, due_date: "2026-09-01" }, "2026-09-20"), status);
  }
});

test("confirmInvoicePayment allows sent, overdue, and payment_pending -> paid", async () => {
  const owner = makeOwner();
  for (const status of ["sent", "overdue", "payment_pending"] as InvoiceStatus[]) {
    const statusCalls: Array<{ userId: string; id: string; status: InvoiceStatus; extra?: Record<string, unknown> }> = [];
    const logged: Array<Omit<Message, "id" | "created" | "at">> = [];
    const res = await confirmInvoicePayment(owner, VALID_ID, {
      getInvoice: async () => makeOwnedRecord({ status }),
      setStatus: async (userId, id, nextStatus, extra) => {
        statusCalls.push({ userId, id, status: nextStatus, extra });
      },
      logMessage: async (m) => {
        logged.push(m);
      },
      now: () => "2026-09-28T12:00:00.000Z",
    });

    assert.equal(res.ok, true);
    assert.equal(res.status, 200);
    if (res.ok) {
      assert.equal(res.body.ok, true);
      assert.equal(res.body.phone, "9731066778");
      assert.match(res.body.thankYou, /Received ₹11,800 for INV-2026-001\. Thank you, Sneha!/);
      assert.match(res.body.thankYou, /Studio Priya$/);
    }
    assert.deepEqual(statusCalls, [
      { userId: owner.id, id: VALID_ID, status: "paid", extra: { paid_at: "2026-09-28T12:00:00.000Z" } },
    ]);
    assert.equal(logged.length, 0);
  }
});

test("confirmInvoicePayment rejects draft, paid, and cancelled with 400", async () => {
  const owner = makeOwner();
  for (const status of ["draft", "paid", "cancelled"] as InvoiceStatus[]) {
    let mutated = false;
    const res = await confirmInvoicePayment(owner, VALID_ID, {
      getInvoice: async () => makeOwnedRecord({ status }),
      setStatus: async () => {
        mutated = true;
      },
      logMessage: async () => {
        mutated = true;
      },
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, 400);
    if (!res.ok) assert.equal(res.error, "This invoice isn't waiting for payment.");
    assert.equal(mutated, false);
  }
});

test("confirmInvoicePayment returns 404 when invoice is missing or owned by someone else", async () => {
  const owner = makeOwner({ id: "ownerA123456789" });
  const otherRecord = makeOwnedRecord({ user: "ownerB123456789" });
  let mutated = false;
  const res = await confirmInvoicePayment(owner, VALID_ID, {
    getInvoice: async (userId) => (otherRecord.invoice.user === userId ? otherRecord : null),
    setStatus: async () => {
      mutated = true;
    },
    logMessage: async () => {
      mutated = true;
    },
  });
  assert.deepEqual(res, { ok: false, status: 404, error: "Not found" });
  assert.equal(mutated, false);
});

test("confirmInvoicePayment logs demo thank-you message only for demo users", async () => {
  const demoOwner = makeOwner({ email: "visitor@demo.invoicesnap.invalid", business_name: "" });
  const logged: Array<Omit<Message, "id" | "created" | "at">> = [];
  const res = await confirmInvoicePayment(demoOwner, VALID_ID, {
    getInvoice: async () => makeOwnedRecord({ status: "payment_pending" }),
    setStatus: async () => {},
    logMessage: async (m) => {
      logged.push(m);
    },
  });
  assert.equal(res.ok, true);
  assert.equal(logged.length, 1);
  assert.equal(logged[0].kind, "thank_you");
  assert.equal(logged[0].channel, "demo");
  assert.equal(thankYouMessage(makeInvoice(), makeClient(), demoOwner).endsWith("!"), true);
});

test("getPublicPayInvoice validates id, rate limit, visibility, and response mapping", async () => {
  assert.equal(isValidRecordId(VALID_ID), true);
  assert.equal(isValidRecordId("short"), false);
  assert.equal(isValidRecordId("ABC123DEF456789"), false);

  const loadOk = async (status: InvoiceStatus, due_date = "2026-09-25"): Promise<PublicPayData> => ({
    invoice: makeInvoice({ status, due_date }),
    user: { business_name: "", city: "", upi_id: "" },
    client: { name: "Sneha Reddy" },
    items: [{ description: "Design", quantity: 1, rate: 10000, amount: 10000 }],
  });

  const rateLimited = await getPublicPayInvoice(VALID_ID, "1.2.3.4", {
    rateLimit: () => false,
    loadPayData: () => loadOk("sent"),
  });
  assert.deepEqual(rateLimited, { ok: false, status: 429, error: "Too many requests" });

  const badId = await getPublicPayInvoice("bad-id", "1.2.3.4", {
    rateLimit: () => true,
    loadPayData: () => loadOk("sent"),
  });
  assert.deepEqual(badId, { ok: false, status: 404, error: "Invoice not found" });

  for (const hidden of ["draft", "cancelled"] as InvoiceStatus[]) {
    const res = await getPublicPayInvoice(VALID_ID, "1.2.3.4", {
      rateLimit: () => true,
      loadPayData: () => loadOk(hidden),
    });
    assert.deepEqual(res, { ok: false, status: 404, error: "Invoice not found" });
  }

  const pastDue = await getPublicPayInvoice(VALID_ID, "1.2.3.4", {
    rateLimit: () => true,
    loadPayData: () => loadOk("sent", "2026-09-20"),
    today: "2026-09-28",
  });
  assert.equal(pastDue.ok, true);
  if (pastDue.ok) {
    assert.equal(pastDue.body.status, "overdue");
    assert.equal(pastDue.body.business_name, "Business");
    assert.equal(pastDue.body.business_city, "");
    assert.equal(pastDue.body.upi_id, null);
    assert.equal(pastDue.body.items.length, 1);
  }

  const missing = await getPublicPayInvoice(VALID_ID, "1.2.3.4", {
    rateLimit: () => true,
    loadPayData: async () => {
      throw new Error("404");
    },
  });
  assert.deepEqual(missing, { ok: false, status: 404, error: "Invoice not found" });
});

test("claimInvoicePayment handles rate limits, invalid ids, idempotency, state guards, and demo replies", async () => {
  const limited = await claimInvoicePayment(VALID_ID, "1.2.3.4", {
    rateLimit: () => false,
    getInvoiceById: async () => makeInvoice(),
    markPending: async () => {},
    invalidateInsights: () => {},
    getOwnerEmail: async () => "a@b.com",
    createDemoReply: async () => {},
  });
  assert.deepEqual(limited, { ok: false, status: 429, error: "Too many requests" });

  const invalidId = await claimInvoicePayment("not-15-chars", "1.2.3.4", {
    rateLimit: () => true,
    getInvoiceById: async () => makeInvoice(),
    markPending: async () => {},
    invalidateInsights: () => {},
    getOwnerEmail: async () => "a@b.com",
    createDemoReply: async () => {},
  });
  assert.deepEqual(invalidId, { ok: false, status: 404, error: "Invoice not found" });

  // Idempotent when already payment_pending
  let pendingUpdates = 0;
  const alreadyPending = await claimInvoicePayment(VALID_ID, "1.2.3.4", {
    rateLimit: () => true,
    getInvoiceById: async () => makeInvoice({ status: "payment_pending" }),
    markPending: async () => {
      pendingUpdates++;
    },
    invalidateInsights: () => {
      pendingUpdates++;
    },
    getOwnerEmail: async () => "a@b.com",
    createDemoReply: async () => {
      pendingUpdates++;
    },
  });
  assert.deepEqual(alreadyPending, { ok: true, status: 200, body: { ok: true } });
  assert.equal(pendingUpdates, 0);

  // Rejects draft, paid, cancelled
  for (const status of ["draft", "paid", "cancelled"] as InvoiceStatus[]) {
    const rejected = await claimInvoicePayment(VALID_ID, "1.2.3.4", {
      rateLimit: () => true,
      getInvoiceById: async () => makeInvoice({ status }),
      markPending: async () => {},
      invalidateInsights: () => {},
      getOwnerEmail: async () => "a@b.com",
      createDemoReply: async () => {},
    });
    assert.deepEqual(rejected, { ok: false, status: 400, error: "This invoice isn't waiting for payment." });
  }

  // Transitions past-due sent (effectiveStatus === "overdue") and logs demo reply for demo owner
  const events: string[] = [];
  const demoReplies: Array<{ body: string; at: string }> = [];
  const claimed = await claimInvoicePayment(VALID_ID, "1.2.3.4", {
    rateLimit: () => true,
    getInvoiceById: async () => makeInvoice({ status: "sent", due_date: "2026-09-20" }),
    markPending: async (id, claimedAt) => {
      events.push(`pending:${id}:${claimedAt}`);
    },
    invalidateInsights: (userId) => {
      events.push(`invalidate:${userId}`);
    },
    getOwnerEmail: async () => "demo1@demo.invoicesnap.invalid",
    createDemoReply: async (data) => {
      demoReplies.push({ body: data.body, at: data.at });
    },
    today: "2026-09-28",
    now: () => "2026-09-28T14:00:00.000Z",
  });
  assert.deepEqual(claimed, { ok: true, status: 200, body: { ok: true } });
  assert.deepEqual(events, [
    `pending:${VALID_ID}:2026-09-28T14:00:00.000Z`,
    "invalidate:owner1234567890",
  ]);
  assert.deepEqual(demoReplies, [
    { body: "Paid ₹11,800 by UPI for INV-2026-001. Please check.", at: "2026-09-28T14:00:00.000Z" },
  ]);

  // Non-demo owner does not receive a demo reply
  let nonDemoMessages = 0;
  const nonDemo = await claimInvoicePayment(VALID_ID, "1.2.3.4", {
    rateLimit: () => true,
    getInvoiceById: async () => makeInvoice({ status: "overdue" }),
    markPending: async () => {},
    invalidateInsights: () => {},
    getOwnerEmail: async () => "real@business.in",
    createDemoReply: async () => {
      nonDemoMessages++;
    },
  });
  assert.deepEqual(nonDemo, { ok: true, status: 200, body: { ok: true } });
  assert.equal(nonDemoMessages, 0);
});
