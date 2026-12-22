import { test } from "node:test";
import assert from "node:assert/strict";
import { runAsOwner } from "../src/lib/api-helpers.ts";
import {
  createOwnerClient,
  listOwnerClients,
  resolveOwnedClient,
  updateOwnerClient,
} from "../src/lib/clients-workflow.ts";
import { gstinCheckChar } from "../src/lib/gst.ts";
import type { Client, Profile } from "../src/lib/types.ts";

const VALID_GSTIN_KA = `29ABCDE1234F1Z${gstinCheckChar("29ABCDE1234F1Z")}`;
const VALID_GSTIN_MH = `27ABCDE1234F1Z${gstinCheckChar("27ABCDE1234F1Z")}`;
const BAD_CHECKSUM_GSTIN = `29ABCDE1234F1Z${VALID_GSTIN_KA.endsWith("0") ? "1" : "0"}`;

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
    source: "manual",
    created: "2026-09-01T00:00:00Z",
    ...overrides,
  };
}

class FakeClientsDb {
  records = new Map<string, Client>();
  seq = 0;
  invalidations: string[] = [];

  constructor(initial: Client[] = []) {
    for (const c of initial) this.records.set(c.id, { ...c });
  }

  listClients = async (userId: string): Promise<Client[]> => {
    return [...this.records.values()]
      .filter((c) => c.user === userId)
      .sort((a, b) => a.name.localeCompare(b.name));
  };

  getClientById = async (id: string): Promise<Client> => {
    const found = this.records.get(id);
    if (!found) throw new Error("404");
    return { ...found };
  };

  getClient = (userId: string, id: string) => resolveOwnedClient(userId, id, this.getClientById);

  createClient = async (data: Omit<Client, "id" | "created">): Promise<Client> => {
    const id = `newclient00000${++this.seq}`.slice(-15);
    const created: Client = { ...data, id, created: "2026-09-28T10:00:00Z" };
    this.records.set(id, created);
    return { ...created };
  };

  updateClient = async (id: string, data: Partial<Client>): Promise<Client> => {
    const existing = this.records.get(id);
    if (!existing) throw new Error("404");
    const updated: Client = { ...existing, ...data };
    this.records.set(id, updated);
    return { ...updated };
  };

  invalidateInsights = (userId: string) => {
    this.invalidations.push(userId);
  };
}

const jsonFail = (error: string, status = 400) => Response.json({ error }, { status });

test("clients routes require authentication (401) before accessing database", async () => {
  const db = new FakeClientsDb([makeClient()]);
  let dbCalls = 0;

  for (const run of [
    () =>
      listOwnerClients(makeOwner(), {
        listClients: async (u) => {
          dbCalls++;
          return db.listClients(u);
        },
      }),
    () =>
      createOwnerClient(
        makeOwner(),
        { name: "Test" },
        {
          createClient: async (d) => {
            dbCalls++;
            return db.createClient(d);
          },
          invalidateInsights: db.invalidateInsights,
        },
      ),
    () =>
      updateOwnerClient(
        makeOwner(),
        "client123456789",
        { name: "Test" },
        {
          getClient: async (u, id) => {
            dbCalls++;
            return db.getClient(u, id);
          },
          updateClient: db.updateClient,
          invalidateInsights: db.invalidateInsights,
        },
      ),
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

test("listOwnerClients returns only the authenticated owner's clients sorted by name", async () => {
  const owner = makeOwner({ id: "ownerA123456789" });
  const db = new FakeClientsDb([
    makeClient({ id: "c1", user: "ownerA123456789", name: "Zara Studio" }),
    makeClient({ id: "c2", user: "ownerB123456789", name: "Other Owner Client" }),
    makeClient({ id: "c3", user: "ownerA123456789", name: "Alpha Co" }),
  ]);

  const res = await listOwnerClients(owner, { listClients: db.listClients });
  assert.equal(res.ok, true);
  assert.equal(res.status, 200);
  if (res.ok) {
    assert.deepEqual(
      res.body.clients.map((c) => c.name),
      ["Alpha Co", "Zara Studio"],
    );
  }
});

test("createOwnerClient validates name, phone, email, and GSTIN without writing on error", async () => {
  const owner = makeOwner();
  const db = new FakeClientsDb();

  const cases: Array<[Record<string, unknown>, RegExp | string]> = [
    [{}, "Please enter the client's name."],
    [{ name: "   " }, "Please enter the client's name."],
    [{ name: 123 }, "Please enter the client's name."],
    [{ name: "Sneha", phone: "98765" }, "Phone numbers need 10 digits."],
    [{ name: "Sneha", email: "not-an-email" }, "That email doesn't look right."],
    [{ name: "Sneha", gst_number: "BADGSTIN" }, /^GSTIN: A GSTIN has 15 characters/],
    [{ name: "Sneha", gst_number: "99ABCDE1234F1Z5" }, "GSTIN: The first two digits aren't a valid state code."],
    [{ name: "Sneha", gst_number: BAD_CHECKSUM_GSTIN }, "GSTIN: The last character doesn't match. Check for a typo."],
  ];

  for (const [payload, expected] of cases) {
    const res = await createOwnerClient(owner, payload, {
      createClient: db.createClient,
      invalidateInsights: db.invalidateInsights,
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, 400);
    if (!res.ok) {
      if (typeof expected === "string") assert.equal(res.error, expected);
      else assert.match(res.error, expected);
    }
  }
  assert.equal(db.records.size, 0);
  assert.equal(db.invalidations.length, 0);
});

test("createOwnerClient normalizes fields, infers state from GSTIN, forces user/source, and invalidates insights", async () => {
  const owner = makeOwner();
  const db = new FakeClientsDb();

  const res = await createOwnerClient(
    owner,
    {
      name: `  ${"N".repeat(95)}  `,
      phone: "+91 98450-12345",
      email: "  Billing@Acme.IN ",
      address: " 12 MG Road ",
      city: " Bengaluru ",
      state: "",
      pincode: " 560001 ",
      gst_number: ` ${VALID_GSTIN_KA.toLowerCase()} `,
      notes: " Net 15 ",
      user: "attacker1234567",
      source: "simulated",
    },
    { createClient: db.createClient, invalidateInsights: db.invalidateInsights },
  );

  assert.equal(res.ok, true);
  assert.equal(res.status, 201);
  if (res.ok) {
    assert.equal(res.body.client.user, owner.id);
    assert.equal(res.body.client.source, "manual");
    assert.equal(res.body.client.name, "N".repeat(80));
    assert.equal(res.body.client.phone, "+919845012345");
    assert.equal(res.body.client.email, "billing@acme.in");
    assert.equal(res.body.client.gst_number, VALID_GSTIN_KA);
    assert.equal(res.body.client.state, "Karnataka");
    assert.equal(res.body.client.notes, "Net 15");
  }
  assert.deepEqual(db.invalidations, [owner.id]);

  // Preserves explicit state and works identically for demo users
  const demoOwner = makeOwner({ id: "demo12345678901", email: "visitor@demo.invoicesnap.invalid" });
  const explicitStateRes = await createOwnerClient(
    demoOwner,
    { name: "Demo Client", gst_number: VALID_GSTIN_KA, state: "Goa" },
    { createClient: db.createClient, invalidateInsights: db.invalidateInsights },
  );
  assert.equal(explicitStateRes.ok, true);
  if (explicitStateRes.ok) {
    assert.equal(explicitStateRes.body.client.user, demoOwner.id);
    assert.equal(explicitStateRes.body.client.state, "Goa");
    assert.equal(explicitStateRes.body.client.source, "manual");
  }
  assert.deepEqual(db.invalidations, [owner.id, demoOwner.id]);
});

test("resolveOwnedClient returns null for invalid record ids without calling the database", async () => {
  let dbCalls = 0;
  for (const badId of ["", "short", "clientA12345678", "client1234567890", "abc' || 1=1"]) {
    const res = await resolveOwnedClient("owner1234567890", badId, async () => {
      dbCalls++;
      return makeClient();
    });
    assert.equal(res, null);
  }
  assert.equal(dbCalls, 0);
});

test("updateOwnerClient enforces ownership (404), validates input (400), and updates owned client (200)", async () => {
  const ownerA = makeOwner({ id: "ownerA123456789" });
  const ownClient = makeClient({ id: "clienta12345678", user: ownerA.id, name: "Old Name", state: "" });
  const otherClient = makeClient({ id: "clientb12345678", user: "ownerB123456789", name: "Other Name" });
  const db = new FakeClientsDb([ownClient, otherClient]);

  // Missing id -> 404
  const missing = await updateOwnerClient(ownerA, "missing00000000", { name: "New" }, db);
  assert.deepEqual(missing, { ok: false, status: 404, error: "Not found" });

  // Another owner's client -> 404 and untouched
  const forbidden = await updateOwnerClient(ownerA, otherClient.id, { name: "Hijacked" }, db);
  assert.deepEqual(forbidden, { ok: false, status: 404, error: "Not found" });
  assert.equal(db.records.get(otherClient.id)?.name, "Other Name");

  // Validation error -> 400 and untouched
  const badGstin = await updateOwnerClient(ownerA, ownClient.id, { name: "New Name", gst_number: "BAD" }, db);
  assert.equal(badGstin.ok, false);
  assert.equal(badGstin.status, 400);
  if (!badGstin.ok) assert.match(badGstin.error, /^GSTIN:/);
  assert.equal(db.records.get(ownClient.id)?.name, "Old Name");

  const badPhone = await updateOwnerClient(ownerA, ownClient.id, { name: "New Name", phone: "12345" }, db);
  assert.deepEqual(badPhone, { ok: false, status: 400, error: "Phone numbers need 10 digits." });

  // Happy path -> 200
  const updated = await updateOwnerClient(
    ownerA,
    ownClient.id,
    { name: "  New Name  ", email: "NEW@EXAMPLE.COM", gst_number: VALID_GSTIN_MH.toLowerCase() },
    db,
  );
  assert.equal(updated.ok, true);
  assert.equal(updated.status, 200);
  if (updated.ok) {
    assert.equal(updated.body.client.name, "New Name");
    assert.equal(updated.body.client.email, "new@example.com");
    assert.equal(updated.body.client.gst_number, VALID_GSTIN_MH);
    assert.equal(updated.body.client.state, "Maharashtra");
  }
  // A successful edit refreshes insights; the rejected edits above did not.
  assert.deepEqual(db.invalidations, ["ownerA123456789"]);
});
