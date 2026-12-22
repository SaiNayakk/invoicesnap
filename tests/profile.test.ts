import { test } from "node:test";
import assert from "node:assert/strict";
import { runAsOwner } from "../src/lib/api-helpers.ts";
import { gstinCheckChar } from "../src/lib/gst.ts";
import { updateOwnerProfile } from "../src/lib/profile-workflow.ts";
import type { Profile } from "../src/lib/types.ts";

const VALID_GSTIN_KA = `29ABCDE1234F1Z${gstinCheckChar("29ABCDE1234F1Z")}`;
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
    invoice_counter: 5,
    default_due_days: 15,
    plan: "free",
    ...overrides,
  };
}

const jsonFail = (error: string, status = 400) => Response.json({ error }, { status });

test("PATCH /api/profile requires authentication (401) before calling database", async () => {
  let updated = false;
  const res = await runAsOwner(
    async (owner) => {
      const result = await updateOwnerProfile(owner, { business_name: "Test" }, {
        updateUser: async () => {
          updated = true;
        },
      });
      return result.ok ? Response.json(result.body, { status: result.status }) : jsonFail(result.error, result.status);
    },
    { getOwner: async () => null, isInputError: () => false, fail: jsonFail },
  );
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: "Please sign in again." });
  assert.equal(updated, false);
});

test("updateOwnerProfile rejects invalid due days, GSTIN, UPI ID, and invoice prefix without updating DB", async () => {
  const owner = makeOwner();
  let dbCalls = 0;
  const updateUser = async () => {
    dbCalls++;
  };

  for (const badDays of [-1, 121, 15.5, "abc", NaN, "", "  ", null, true, false]) {
    const res = await updateOwnerProfile(owner, { default_due_days: badDays }, { updateUser });
    assert.deepEqual(res, { ok: false, status: 400, error: "Payment terms must be 0 to 120 days." });
  }

  for (const [gst, match] of [
    ["12345", /^GSTIN: A GSTIN has 15 characters/],
    ["99ABCDE1234F1Z5", /^GSTIN: The first two digits aren't a valid state code\.$/],
    [BAD_CHECKSUM_GSTIN, /^GSTIN: The last character doesn't match/],
  ] as const) {
    const res = await updateOwnerProfile(owner, { gst_number: gst }, { updateUser });
    assert.equal(res.ok, false);
    assert.equal(res.status, 400);
    if (!res.ok) assert.match(res.error, match);
  }

  for (const badUpi of ["not-upi", "a@okaxis", "name@123", "name@a", "user name@okaxis"]) {
    const res = await updateOwnerProfile(owner, { upi_id: badUpi }, { updateUser });
    assert.deepEqual(res, { ok: false, status: 400, error: "A UPI ID looks like name@bank." });
  }

  for (const badPrefix of ["", "   ", "INV-1", "INV_1", "INV 1", 123]) {
    const res = await updateOwnerProfile(owner, { invoice_prefix: badPrefix }, { updateUser });
    assert.deepEqual(res, { ok: false, status: 400, error: "Use letters and numbers for the invoice prefix." });
  }

  assert.equal(dbCalls, 0);
});

test("updateOwnerProfile whitelists fields, normalizes values, infers state from GSTIN, and handles demo users", async () => {
  const owner = makeOwner();
  const updates: Array<{ userId: string; patch: Record<string, string | number> }> = [];

  const res = await updateOwnerProfile(
    owner,
    {
      business_name: `  ${"B".repeat(95)}  `,
      address: " 42 Indiranagar ",
      city: " Bengaluru ",
      state: "",
      pincode: " 560038 ",
      phone: " 9876543210 ",
      gst_number: ` ${VALID_GSTIN_KA.toLowerCase()} `,
      pan_number: " ABCDE1234F ",
      upi_id: " priya.studio@okicici ",
      bank_name: " HDFC ",
      bank_account_number: " 123456789012 ",
      bank_ifsc: " HDFC0001234 ",
      invoice_prefix: " nls26 ",
      default_due_days: "30",
      // Non-whitelisted fields must be ignored
      plan: "business",
      invoice_counter: 999,
      email: "attacker@evil.com",
      id: "otheruser123456",
    },
    {
      updateUser: async (userId, patch) => {
        updates.push({ userId, patch });
      },
    },
  );

  assert.deepEqual(res, { ok: true, status: 200, body: { ok: true } });
  assert.equal(updates.length, 1);
  assert.equal(updates[0].userId, owner.id);
  assert.deepEqual(updates[0].patch, {
    business_name: "B".repeat(80),
    address: "42 Indiranagar",
    city: "Bengaluru",
    state: "Karnataka",
    pincode: "560038",
    phone: "9876543210",
    gst_number: VALID_GSTIN_KA,
    pan_number: "ABCDE1234F",
    upi_id: "priya.studio@okicici",
    bank_name: "HDFC",
    bank_account_number: "123456789012",
    bank_ifsc: "HDFC0001234",
    invoice_prefix: "NLS26",
    default_due_days: 30,
  });

  // Clearing GSTIN and UPI ID, boundary due days 0 and 120, explicit state preservation, and demo user
  const demoOwner = makeOwner({ id: "demo12345678901", email: "visitor@demo.invoicesnap.invalid", plan: "pro" });
  const demoUpdates: Array<{ userId: string; patch: Record<string, string | number> }> = [];

  const clearRes = await updateOwnerProfile(
    demoOwner,
    { gst_number: "", upi_id: "", default_due_days: 0 },
    { updateUser: async (userId, patch) => { demoUpdates.push({ userId, patch }); } },
  );
  assert.deepEqual(clearRes, { ok: true, status: 200, body: { ok: true } });
  assert.deepEqual(demoUpdates[0], {
    userId: demoOwner.id,
    patch: { gst_number: "", upi_id: "", default_due_days: 0 },
  });

  const keepStateRes = await updateOwnerProfile(
    demoOwner,
    { gst_number: VALID_GSTIN_KA, state: "Goa", default_due_days: 120, city: 42 },
    { updateUser: async (userId, patch) => { demoUpdates.push({ userId, patch }); } },
  );
  assert.deepEqual(keepStateRes, { ok: true, status: 200, body: { ok: true } });
  assert.deepEqual(demoUpdates[1], {
    userId: demoOwner.id,
    patch: { gst_number: VALID_GSTIN_KA, state: "Goa", default_due_days: 120, city: "" },
  });
});

test("updateOwnerProfile accepts zero payment terms (due on receipt)", async () => {
  for (const zero of [0, "0"]) {
    const patches: Array<Record<string, string | number>> = [];
    const res = await updateOwnerProfile(makeOwner(), { default_due_days: zero }, {
      updateUser: async (_id, patch) => {
        patches.push(patch);
      },
    });
    assert.equal(res.ok, true);
    assert.deepEqual(patches, [{ default_due_days: 0 }]);
  }
});
