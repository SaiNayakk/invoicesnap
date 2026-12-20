import { test } from "node:test";
import assert from "node:assert/strict";
import { runAsOwner } from "../src/lib/api-helpers.ts";
import { resolveOwnedClient } from "../src/lib/clients-workflow.ts";
import { gstinCheckChar } from "../src/lib/gst.ts";
import {
  createInvoiceRecord,
  createOwnerInvoice,
  deleteOwnerInvoice,
  getOwnerInvoice,
  listOwnerInvoices,
  patchOwnerInvoice,
  resolveOwnedInvoiceBundle,
  type CreateInvoiceItemRow,
  type CreateInvoiceRow,
} from "../src/lib/invoice-workflow.ts";
import type { Client, Invoice, InvoiceItem, InvoiceStatus, Message, Profile } from "../src/lib/types.ts";

const VALID_GSTIN_KA = `29ABCDE1234F1Z${gstinCheckChar("29ABCDE1234F1Z")}`;
const VALID_GSTIN_MH = `27ABCDE1234F1Z${gstinCheckChar("27ABCDE1234F1Z")}`;
const OWNER_ID = "owner1234567890";
const OTHER_ID = "other1234567890";
const CLIENT_ID = "client123456789";
const OTHER_CLIENT_ID = "othercli1234567";
const INV_ID = "inv123456789012";
const OTHER_INV_ID = "otherinv1234567";

function makeOwner(overrides: Partial<Profile> = {}): Profile {
  return {
    id: OWNER_ID,
    email: "priya@studio.in",
    business_name: "Studio Priya",
    address: "",
    city: "Bengaluru",
    state: "Karnataka",
    pincode: "560001",
    phone: "9876543210",
    gst_number: VALID_GSTIN_KA,
    pan_number: "",
    upi_id: "priya@upi",
    bank_name: "",
    bank_account_number: "",
    bank_ifsc: "",
    invoice_prefix: "INV",
    invoice_counter: 0,
    default_due_days: 15,
    plan: "free",
    ...overrides,
  };
}

function makeClient(overrides: Partial<Client> = {}): Client {
  return {
    id: CLIENT_ID,
    user: OWNER_ID,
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
    id: INV_ID,
    user: OWNER_ID,
    client: CLIENT_ID,
    invoice_number: "INV-2026-001",
    status: "draft",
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
    sent_at: "",
    paid_at: "",
    claimed_at: "",
    reminder_count: 0,
    last_reminder_at: "",
    source: "manual",
    created: "2026-09-01T10:00:00Z",
    ...overrides,
  };
}

class FakeInvoicesDb {
  users = new Map<string, Profile>();
  clients = new Map<string, Client>();
  invoices = new Map<string, Invoice>();
  items = new Map<string, InvoiceItem[]>();
  messages = new Map<string, Message[]>();
  invalidations: string[] = [];
  seq = 0;

  constructor(opts: { users?: Profile[]; clients?: Client[]; invoices?: Invoice[] } = {}) {
    for (const u of opts.users ?? []) this.users.set(u.id, { ...u });
    for (const c of opts.clients ?? []) this.clients.set(c.id, { ...c });
    for (const i of opts.invoices ?? []) this.invoices.set(i.id, { ...i });
  }

  listInvoices = async (userId: string): Promise<Invoice[]> => {
    return [...this.invoices.values()].filter((i) => i.user === userId);
  };

  getClient = (userId: string, id: string) =>
    resolveOwnedClient(userId, id, async (cid) => {
      const c = this.clients.get(cid);
      if (!c) throw new Error("404");
      return { ...c };
    });

  getInvoice = (userId: string, id: string, today = "2026-09-20") =>
    resolveOwnedInvoiceBundle(userId, id, {
      getInvoiceById: async (iid) => {
        const inv = this.invoices.get(iid);
        if (!inv) throw new Error("404");
        return { ...inv };
      },
      getItems: async (iid) => [...(this.items.get(iid) ?? [])],
      getClientById: async (cid) => {
        const c = this.clients.get(cid);
        if (!c) throw new Error("404");
        return { ...c };
      },
      getMessages: async (iid) => [...(this.messages.get(iid) ?? [])],
      today,
    });

  createInvoice = async (owner: Profile, input: Parameters<typeof createInvoiceRecord>[1], status: "draft" | "sent") =>
    createInvoiceRecord(owner, input, status, {
      getClient: this.getClient,
      getUserNumbering: async (userId) => {
        const u = this.users.get(userId);
        if (!u) throw new Error("404");
        return { invoice_counter: u.invoice_counter, invoice_prefix: u.invoice_prefix };
      },
      updateUserCounter: async (userId, counter) => {
        const u = this.users.get(userId);
        if (u) u.invoice_counter = counter;
      },
      createInvoice: async (data: CreateInvoiceRow) => {
        const id = `newinv00000000${++this.seq}`.slice(-15);
        const created: Invoice = {
          ...data,
          id,
          paid_at: "",
          claimed_at: "",
          last_reminder_at: "",
          created: "2026-09-20T10:00:00Z",
        };
        this.invoices.set(id, created);
        return { ...created };
      },
      createItems: async (rows: CreateInvoiceItemRow[]) => {
        for (const r of rows) {
          const list = this.items.get(r.invoice) ?? [];
          list.push({ ...r, id: `item0000000000${list.length + 1}`.slice(-15) });
          this.items.set(r.invoice, list);
        }
      },
      invalidateInsights: (userId) => this.invalidations.push(userId),
      now: () => new Date("2026-09-20T10:00:00.000Z"),
    });

  setStatus = async (userId: string, id: string, status: InvoiceStatus, extra: Record<string, unknown> = {}) => {
    const inv = this.invoices.get(id);
    if (inv) {
      this.invoices.set(id, { ...inv, status, ...extra });
      this.invalidations.push(userId);
    }
  };

  deleteInvoice = async (id: string) => {
    this.invoices.delete(id);
    this.items.delete(id);
  };

  invalidateInsights = (userId: string) => {
    this.invalidations.push(userId);
  };
}

const jsonFail = (error: string, status = 400) => Response.json({ error }, { status });

test("invoices routes require authentication (401) before accessing database", async () => {
  const owner = makeOwner();
  let dbCalls = 0;

  for (const run of [
    () =>
      listOwnerInvoices(owner, {
        listInvoices: async () => {
          dbCalls++;
          return [];
        },
      }),
    () =>
      createOwnerInvoice(owner, {}, {
        createInvoice: async () => {
          dbCalls++;
          return makeInvoice();
        },
      }),
    () =>
      getOwnerInvoice(owner, INV_ID, {
        getInvoice: async () => {
          dbCalls++;
          return null;
        },
      }),
    () =>
      patchOwnerInvoice(owner, INV_ID, { action: "cancel" }, {
        getInvoice: async () => {
          dbCalls++;
          return null;
        },
        setStatus: async () => {
          dbCalls++;
        },
      }),
    () =>
      deleteOwnerInvoice(owner, INV_ID, {
        getInvoice: async () => {
          dbCalls++;
          return null;
        },
        deleteInvoice: async () => {
          dbCalls++;
        },
        invalidateInsights: () => {
          dbCalls++;
        },
      }),
  ]) {
    const res = await runAsOwner(
      async () => {
        const result = await run();
        return result.ok ? Response.json(result.body, { status: result.status }) : jsonFail(result.error, result.status);
      },
      { getOwner: async () => null, isInputError: () => false, fail: jsonFail },
    );
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: "Please sign in again." });
  }
  assert.equal(dbCalls, 0);
});

test("listOwnerInvoices returns only the owner's invoices", async () => {
  const owner = makeOwner();
  const db = new FakeInvoicesDb({
    invoices: [
      makeInvoice({ id: "inv1", user: OWNER_ID }),
      makeInvoice({ id: "inv2", user: OTHER_ID }),
    ],
  });
  const res = await listOwnerInvoices(owner, { listInvoices: db.listInvoices });
  assert.equal(res.ok, true);
  assert.equal(res.status, 200);
  if (res.ok) {
    assert.deepEqual(
      res.body.invoices.map((i) => i.id),
      ["inv1"],
    );
  }
});

test("createOwnerInvoice rejects invalid payloads and foreign/missing clients with 400", async () => {
  const owner = makeOwner();
  const db = new FakeInvoicesDb({
    users: [owner],
    clients: [makeClient(), makeClient({ id: OTHER_CLIENT_ID, user: OTHER_ID })],
  });

  const base = {
    client: CLIENT_ID,
    items: [{ description: "Design", quantity: 1, rate: 5000 }],
    gst_rate: 18,
    invoice_date: "2026-09-20",
    due_date: "2026-09-30",
  };

  const cases: Array<[Record<string, unknown>, string]> = [
    [{ ...base, client: "" }, "Please choose a client."],
    [{ ...base, client: "SHORT" }, "Please choose a client."],
    [{ ...base, items: [] }, "Add at least one line item."],
    [{ ...base, items: [{ description: "   ", quantity: 1, rate: 0 }] }, "Add at least one line item."],
    [{ ...base, items: [{ description: "", quantity: 1, rate: 500 }] }, "Every line needs a description."],
    [{ ...base, items: [{ description: "Logo", quantity: 0, rate: 500 }] }, 'Check the quantity for "Logo".'],
    [{ ...base, items: [{ description: "Logo", quantity: 100_001, rate: 500 }] }, 'Check the quantity for "Logo".'],
    [{ ...base, items: [{ description: "Logo", quantity: 1, rate: -1 }] }, 'Check the rate for "Logo".'],
    [{ ...base, items: [{ description: "Logo", quantity: 1, rate: 10_000_001 }] }, 'Check the rate for "Logo".'],
    [{ ...base, gst_rate: 10 }, "GST must be 0, 5, 12, 18 or 28%."],
    [{ ...base, invoice_date: "2026-09-20", due_date: "2026-09-19" }, "The due date can't be before the invoice date."],
    [{ ...base, client: "missing12345678" }, "That client doesn't exist."],
    [{ ...base, client: OTHER_CLIENT_ID }, "That client doesn't exist."],
  ];

  for (const [payload, expectedError] of cases) {
    const res = await createOwnerInvoice(owner, payload, { createInvoice: db.createInvoice, today: "2026-09-20" });
    assert.deepEqual(res, { ok: false, status: 400, error: expectedError });
  }
  assert.equal(db.invoices.size, 0);
  assert.equal(db.users.get(OWNER_ID)?.invoice_counter, 0);
  assert.equal(db.invalidations.length, 0);
});

test("createOwnerInvoice creates draft with numbering, intra/inter GST split, items, and insights invalidation", async () => {
  const owner = makeOwner({ invoice_prefix: "NLS", invoice_counter: 4 });
  const intraClient = makeClient({ id: CLIENT_ID, state: "Karnataka", gst_number: "" });
  const interClient = makeClient({ id: "clientmh1234567", state: "Maharashtra", gst_number: VALID_GSTIN_MH });
  const db = new FakeInvoicesDb({
    users: [owner],
    clients: [intraClient, interClient],
  });

  // Intra-state draft with defaulted dates, HSN sanitization, source coercion ("simulated" -> "manual")
  const intraRes = await createOwnerInvoice(
    owner,
    {
      client: intraClient.id,
      items: [
        { description: "  UI Design  ", hsn_sac: "9983-14", quantity: 1.5, rate: 1000.01 },
        { description: "", hsn_sac: "", quantity: 1, rate: 0 }, // blank row filtered out
      ],
      gst_rate: 18,
      notes: " Thank you ",
      terms: " Net 15 ",
      source: "simulated",
    },
    { createInvoice: db.createInvoice, today: "2026-09-20" },
  );

  assert.equal(intraRes.ok, true);
  assert.equal(intraRes.status, 201);
  if (intraRes.ok) {
    const inv = intraRes.body.invoice;
    assert.equal(inv.invoice_number, "NLS-2026-005");
    assert.equal(inv.status, "draft");
    assert.equal(inv.sent_at, "");
    assert.equal(inv.invoice_date, "2026-09-20");
    assert.equal(inv.due_date, "2026-10-05");
    assert.equal(inv.supply_type, "intra");
    assert.equal(inv.subtotal, 1500.02);
    assert.equal(inv.gst_amount, 270);
    assert.equal(inv.cgst_amount, 135);
    assert.equal(inv.sgst_amount, 135);
    assert.equal(inv.igst_amount, 0);
    assert.equal(inv.total, 1770.02);
    assert.equal(inv.source, "manual");
    const createdItems = db.items.get(inv.id) ?? [];
    assert.equal(createdItems.length, 1);
    assert.equal(createdItems[0].hsn_sac, "998314");
    assert.equal(createdItems[0].amount, 1500.02);
    assert.equal(createdItems[0].sort_order, 0);
  }
  assert.equal(db.users.get(OWNER_ID)?.invoice_counter, 5);

  // Inter-state draft with fallback prefix ("INV"), explicit dates, and source="ai"
  db.users.get(OWNER_ID)!.invoice_prefix = "";
  const interRes = await createOwnerInvoice(
    owner,
    {
      client: interClient.id,
      items: [{ description: "Consulting", quantity: 2, rate: 5000 }],
      gst_rate: 18,
      invoice_date: "2026-09-15",
      due_date: "2026-09-25",
      source: "ai",
    },
    { createInvoice: db.createInvoice, today: "2026-09-20" },
  );

  assert.equal(interRes.ok, true);
  if (interRes.ok) {
    const inv = interRes.body.invoice;
    assert.equal(inv.invoice_number, "INV-2026-006");
    assert.equal(inv.supply_type, "inter");
    assert.equal(inv.cgst_amount, 0);
    assert.equal(inv.sgst_amount, 0);
    assert.equal(inv.igst_amount, 1800);
    assert.equal(inv.total, 11800);
    assert.equal(inv.source, "ai");
  }
  assert.deepEqual(db.invalidations, [OWNER_ID, OWNER_ID]);
});

test("resolveOwnedInvoiceBundle rejects invalid record ids without calling DB and rejects cross-tenant clients", async () => {
  let dbCalls = 0;
  for (const badId of ["", "short", "invA23456789012", "inv1234567890123", "inv' || 1=1"]) {
    const res = await resolveOwnedInvoiceBundle(OWNER_ID, badId, {
      getInvoiceById: async () => {
        dbCalls++;
        return makeInvoice();
      },
      getItems: async () => {
        dbCalls++;
        return [];
      },
      getClientById: async () => {
        dbCalls++;
        return makeClient();
      },
      getMessages: async () => {
        dbCalls++;
        return [];
      },
    });
    assert.equal(res, null);
  }
  assert.equal(dbCalls, 0);

  const foreignClient = makeClient({ id: OTHER_CLIENT_ID, user: OTHER_ID });
  const invWithForeignClient = makeInvoice({ id: INV_ID, user: OWNER_ID, client: OTHER_CLIENT_ID });
  const db = new FakeInvoicesDb({ clients: [foreignClient], invoices: [invWithForeignClient] });
  assert.equal(await db.getInvoice(OWNER_ID, INV_ID), null);
  assert.deepEqual(await getOwnerInvoice(makeOwner(), INV_ID, db), { ok: false, status: 404, error: "Not found" });
});

test("getOwnerInvoice enforces ownership (404) and returns bundle with effectiveStatus", async () => {
  const owner = makeOwner();
  const client = makeClient();
  const pastDueSent = makeInvoice({ id: INV_ID, user: OWNER_ID, status: "sent", due_date: "2026-09-10" });
  const foreignInv = makeInvoice({ id: OTHER_INV_ID, user: OTHER_ID, status: "sent" });
  const db = new FakeInvoicesDb({ clients: [client], invoices: [pastDueSent, foreignInv] });
  db.items.set(INV_ID, [{ id: "it1", invoice: INV_ID, description: "Work", hsn_sac: "", quantity: 1, rate: 10000, amount: 10000, sort_order: 0 }]);
  db.messages.set(INV_ID, [{ id: "m1", user: OWNER_ID, client: CLIENT_ID, invoice: INV_ID, kind: "invoice", channel: "demo", body: "Hi", tone: "", ai_written: false, at: "2026-09-01T10:00:00Z", created: "2026-09-01T10:00:00Z" }]);

  assert.deepEqual(await getOwnerInvoice(owner, "missing00000000", db), { ok: false, status: 404, error: "Not found" });
  assert.deepEqual(await getOwnerInvoice(owner, OTHER_INV_ID, db), { ok: false, status: 404, error: "Not found" });

  const found = await getOwnerInvoice(owner, INV_ID, db);
  assert.equal(found.ok, true);
  assert.equal(found.status, 200);
  if (found.ok) {
    assert.equal(found.body.invoice.status, "overdue");
    assert.equal(found.body.client.id, CLIENT_ID);
    assert.equal(found.body.items.length, 1);
    assert.equal(found.body.messages.length, 1);
  }
});

test("patchOwnerInvoice enforces ownership, state transitions for cancel/reopen, and rejects disallowed changes", async () => {
  const owner = makeOwner();
  const client = makeClient();
  const db = new FakeInvoicesDb({
    clients: [client],
    invoices: [
      makeInvoice({ id: "invdraft0000001", status: "draft" }),
      makeInvoice({ id: "invsent00000001", status: "sent", due_date: "2026-09-30" }),
      makeInvoice({ id: "invpend00000001", status: "payment_pending", claimed_at: "2026-09-18T10:00:00Z" }),
      makeInvoice({ id: "invpaid00000001", status: "paid", paid_at: "2026-09-18T10:00:00Z" }),
      makeInvoice({ id: OTHER_INV_ID, user: OTHER_ID, status: "sent" }),
    ],
  });

  // Ownership / missing -> 404
  assert.deepEqual(await patchOwnerInvoice(owner, "missing00000000", { action: "cancel" }, db), {
    ok: false,
    status: 404,
    error: "Not found",
  });
  assert.deepEqual(await patchOwnerInvoice(owner, OTHER_INV_ID, { action: "cancel" }, db), {
    ok: false,
    status: 404,
    error: "Not found",
  });
  assert.equal(db.invoices.get(OTHER_INV_ID)?.status, "sent");

  // Reopen works only for payment_pending -> sent with cleared claimed_at
  const reopened = await patchOwnerInvoice(owner, "invpend00000001", { action: "reopen" }, db);
  assert.deepEqual(reopened, { ok: true, status: 200, body: { ok: true } });
  assert.equal(db.invoices.get("invpend00000001")?.status, "sent");
  assert.equal(db.invoices.get("invpend00000001")?.claimed_at, "");

  // Reopen rejected for draft, sent, paid
  for (const id of ["invdraft0000001", "invsent00000001", "invpaid00000001"]) {
    const res = await patchOwnerInvoice(owner, id, { action: "reopen" }, db);
    assert.deepEqual(res, { ok: false, status: 400, error: "That change isn't allowed for this invoice." });
  }

  // Cancel works for draft and sent, rejected for paid
  const cancelled = await patchOwnerInvoice(owner, "invsent00000001", { action: "cancel" }, db);
  assert.deepEqual(cancelled, { ok: true, status: 200, body: { ok: true } });
  assert.equal(db.invoices.get("invsent00000001")?.status, "cancelled");

  const paidCancel = await patchOwnerInvoice(owner, "invpaid00000001", { action: "cancel" }, db);
  assert.deepEqual(paidCancel, { ok: false, status: 400, error: "That change isn't allowed for this invoice." });
  assert.equal(db.invoices.get("invpaid00000001")?.status, "paid");

  // Invalid/missing action -> 400
  const invalidAction = await patchOwnerInvoice(owner, "invdraft0000001", { action: "mark_paid" }, db);
  assert.deepEqual(invalidAction, { ok: false, status: 400, error: "That change isn't allowed for this invoice." });
});

test("deleteOwnerInvoice enforces ownership (404), restricts deletion to drafts (400), and invalidates insights", async () => {
  const owner = makeOwner();
  const client = makeClient();
  const db = new FakeInvoicesDb({
    clients: [client],
    invoices: [
      makeInvoice({ id: "invdraft0000001", status: "draft" }),
      makeInvoice({ id: "invsent00000001", status: "sent", due_date: "2026-09-30" }),
      makeInvoice({ id: "invover00000001", status: "sent", due_date: "2026-09-05" }),
      makeInvoice({ id: "invpend00000001", status: "payment_pending" }),
      makeInvoice({ id: "invpaid00000001", status: "paid" }),
      makeInvoice({ id: "invcanc00000001", status: "cancelled" }),
      makeInvoice({ id: OTHER_INV_ID, user: OTHER_ID, status: "draft" }),
    ],
  });

  // Missing or foreign draft -> 404
  assert.deepEqual(await deleteOwnerInvoice(owner, "missing00000000", db), { ok: false, status: 404, error: "Not found" });
  assert.deepEqual(await deleteOwnerInvoice(owner, OTHER_INV_ID, db), { ok: false, status: 404, error: "Not found" });
  assert.ok(db.invoices.has(OTHER_INV_ID));

  // Non-drafts -> 400 and preserved
  for (const id of ["invsent00000001", "invover00000001", "invpend00000001", "invpaid00000001", "invcanc00000001"]) {
    const res = await deleteOwnerInvoice(owner, id, db);
    assert.deepEqual(res, { ok: false, status: 400, error: "Only drafts can be deleted. Cancel a sent invoice instead." });
    assert.ok(db.invoices.has(id));
  }
  assert.equal(db.invalidations.length, 0);

  // Draft -> 200, deleted, insights invalidated
  const deleted = await deleteOwnerInvoice(owner, "invdraft0000001", db);
  assert.deepEqual(deleted, { ok: true, status: 200, body: { ok: true } });
  assert.equal(db.invoices.has("invdraft0000001"), false);
  assert.deepEqual(db.invalidations, [OWNER_ID]);
});
