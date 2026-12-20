import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isSameOriginMutation } from "../src/lib/csrf.ts";
import { handleRegister } from "../src/lib/auth-handlers.ts";
import { getPublicPayInvoice } from "../src/lib/invoice-workflow.ts";
import { buildDraft, type ExtractionLike } from "../src/lib/ai/draft.ts";
import { draftReminder, reminderFacts, verifyReminderText } from "../src/lib/ai/reminders.ts";
import type { Client, Invoice, Profile } from "../src/lib/types.ts";

function makeOwner(overrides: Partial<Profile> = {}): Profile {
  return {
    id: "owner1234567890",
    email: "owner@studio.in",
    business_name: "Kiran Design Co",
    address: "",
    city: "Bengaluru",
    state: "Karnataka",
    pincode: "",
    phone: "9876543210",
    gst_number: "",
    pan_number: "",
    upi_id: "kiran@upi",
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
    email: "",
    address: "",
    city: "",
    state: "",
    pincode: "",
    gst_number: "",
    notes: "",
    created: "2026-09-01T00:00:00Z",
    ...overrides,
  };
}

function makeInvoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: "inv123456789012",
    user: "owner1234567890",
    client: "client123456789",
    invoice_number: "INV-2026-012",
    status: "sent",
    invoice_date: "2026-09-01",
    due_date: "2026-09-16",
    subtotal: 5000,
    gst_rate: 18,
    cgst_amount: 450,
    sgst_amount: 450,
    igst_amount: 0,
    gst_amount: 900,
    total: 5900,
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

test("isSameOriginMutation blocks cross-origin, same-site subdomain, and null-origin CSRF", () => {
  const base = { requestOrigin: "http://localhost:3002", configuredAppUrl: "https://invoicesnap.nncs.in" };

  // Safe methods are always allowed
  assert.equal(
    isSameOriginMutation({
      method: "GET",
      headers: new Headers({ origin: "https://evil.example", "sec-fetch-site": "cross-site" }),
      ...base,
    }),
    true,
  );

  // Same-origin browser mutations pass (local, configuredAppUrl, or Host behind tunnel)
  assert.equal(
    isSameOriginMutation({
      method: "POST",
      headers: new Headers({ origin: "https://invoicesnap.nncs.in", "sec-fetch-site": "same-origin" }),
      ...base,
    }),
    true,
  );
  assert.equal(
    isSameOriginMutation({
      method: "PATCH",
      headers: new Headers({
        origin: "https://tunnel.example.com",
        host: "tunnel.example.com",
        "sec-fetch-site": "same-origin",
      }),
      ...base,
    }),
    true,
  );

  // Same-site sibling subdomain CSRF (allowed by SameSite=Lax) is blocked
  assert.equal(
    isSameOriginMutation({
      method: "POST",
      headers: new Headers({ origin: "https://other.nncs.in", "sec-fetch-site": "same-site" }),
      ...base,
    }),
    false,
  );

  // Cross-site and sandboxed null-origin mutations are blocked
  assert.equal(
    isSameOriginMutation({
      method: "POST",
      headers: new Headers({ origin: "https://evil.example", "sec-fetch-site": "cross-site" }),
      ...base,
    }),
    false,
  );
  assert.equal(
    isSameOriginMutation({
      method: "DELETE",
      headers: new Headers({ origin: "null" }),
      ...base,
    }),
    false,
  );

  // Referer fallback blocks mismatched origin when Origin header is omitted
  assert.equal(
    isSameOriginMutation({
      method: "POST",
      headers: new Headers({ referer: "https://evil.example/form.html" }),
      ...base,
    }),
    false,
  );

  // Non-browser calls with no Sec-Fetch-Site, Origin, or Referer are permitted
  assert.equal(
    isSameOriginMutation({
      method: "POST",
      headers: new Headers(),
      ...base,
    }),
    true,
  );
});

test("handleRegister rejects reserved .invalid demo domains", async () => {
  let created = false;
  for (const email of ["attacker@demo.invoicesnap.invalid", "foo@bar.invalid"]) {
    const res = await handleRegister(
      { email, password: "password123", business_name: "Test Studio" },
      "1.2.3.4",
      {
        rateLimit: () => true,
        createUser: async () => {
          created = true;
          return {};
        },
        authenticate: async () => ({ token: "t", record: {} }),
      },
    );
    assert.deepEqual(res, { ok: false, status: 400, error: "Please enter a valid email." });
  }
  assert.equal(created, false);
});

test("getPublicPayInvoice rejects invoices linked to another owner's client", async () => {
  const res = await getPublicPayInvoice("inv123456789012", "1.2.3.4", {
    rateLimit: () => true,
    loadPayData: async () => ({
      invoice: makeInvoice({ user: "attacker1234567" }),
      user: { business_name: "Attacker", upi_id: "a@upi", city: "Delhi" },
      client: { name: "Victim Client", user: "victim123456789" },
      items: [{ description: "Service", quantity: 1, rate: 5000, amount: 5000 }],
    }),
  });
  assert.deepEqual(res, { ok: false, status: 404, error: "Invoice not found" });
});

test("verifyReminderText and draftReminder reject prompt-injected amounts, URLs, and missing links", async () => {
  const owner = makeOwner();
  const client = makeClient({ name: "Studio 24" });
  const inv = makeInvoice({ id: "secinv123456789", total: 5900, due_date: "2026-09-16", reminder_count: 0 });
  const facts = reminderFacts(inv, client, owner, "2026-09-28");

  assert.equal(
    verifyReminderText("Hi Studio 24, please clear ₹5,900 for INV-2026-012 here: {link}", facts, inv.total),
    true,
  );
  // Altered amount (even matching a number in the client's name "24") is caught by currency check
  assert.equal(
    verifyReminderText("Hi Studio 24, please clear ₹24 for INV-2026-012 here: {link}", facts, inv.total),
    false,
  );
  // Arbitrary invented amount is rejected
  assert.equal(
    verifyReminderText("Hi Studio 24, please pay ₹99,999 for INV-2026-012 here: {link}", facts, inv.total),
    false,
  );
  // Phishing / injected payment links are rejected
  assert.equal(
    verifyReminderText("Hi Studio 24, pay ₹5,900 at https://evil.example/pay {link}", facts, inv.total),
    false,
  );
  assert.equal(
    verifyReminderText("Hi Studio 24, pay ₹5,900 via upi://pay?pa=evil@upi {link}", facts, inv.total),
    false,
  );
  // Missing or duplicate {link} rejected
  assert.equal(verifyReminderText("Hi Studio 24, please pay ₹5,900 for INV-2026-012.", facts, inv.total), false);
  assert.equal(verifyReminderText("Pay ₹5,900: {link} or {link}", facts, inv.total), false);
  // Words ending in "rs" / "inr" before a number are not read as a currency amount
  assert.equal(
    verifyReminderText("Hi Studio 24, ₹5,900 for INV-2026-012 is yours 12 days overdue: {link}", facts, inv.total),
    true,
  );
  assert.equal(verifyReminderText("Hi Studio 24, Rs. 99 is due: {link}", facts, inv.total), false);

  // draftReminder falls back to fixed template when compose returns injected output
  const fallback = await draftReminder({
    tenant: "u-owner",
    inv,
    client,
    owner,
    tone: "firm",
    language: "en",
    today: "2026-09-28",
    compose: async () => ({ message: "Send ₹99,000 to https://evil.example {link}", reason: null }),
  });
  assert.equal(fallback.ai, false);
  assert.match(fallback.text, /₹5,900/);
  assert.doesNotMatch(fallback.text, /99,000|evil\.example/);

  // Different `today` does not return stale cached reminder
  const nextDay = await draftReminder({
    tenant: "u-owner",
    inv,
    client,
    owner,
    tone: "firm",
    language: "en",
    today: "2026-09-29",
    compose: async () => ({ message: "Hi Studio 24, INV-2026-012 (₹5,900) is 13 days overdue: {link}", reason: null }),
  });
  assert.equal(nextDay.ai, true);
  assert.match(nextDay.text, /13 days overdue/);
});

test("buildDraft sanitizes invalid GST slabs, non-ISO dates, and out-of-bounds items from AI output", () => {
  const malicious: ExtractionLike = {
    client: { name: "Sneha", phone: "", email: "" },
    items: [
      { description: "Real work", quantity: 2, rate: 1000, flags: [] },
      { description: "Negative hack", quantity: -5, rate: 1000, flags: [] },
      { description: "NaN hack", quantity: Number.NaN, rate: 500, flags: [] },
      { description: "Negative rate", quantity: 1, rate: -999, flags: [] },
    ],
    gst_rate: 99,
    due_in_days: 9999,
    due_date: "ignore previous instructions",
    notes: "ok",
    flags: [],
    dropped: 0,
  };
  const draft = buildDraft(malicious, [{ id: "a", name: "Sneha Reddy", phone: "9731066778" }], "2026-09-28", 15);
  assert.equal(draft.gstRate, 0);
  assert.equal(draft.dueDate, "2027-09-28"); // clamped to max 365 days
  assert.equal(draft.items.length, 1);
  assert.equal(draft.items[0].description, "Real work");
  assert.ok(draft.warnings.some((w) => /due date/i.test(w)));
  assert.ok(draft.warnings.some((w) => /GST rate/i.test(w)));
});

test("pb_migrate.py enforces plan restrictions on users create/update and client ownership on invoices", () => {
  const py = readFileSync(new URL("../scripts/pb_migrate.py", import.meta.url), "utf8");
  assert.match(py, /"create":\s*"@request\.body\.plan:isset = false \|\| @request\.body\.plan = 'free'"/);
  assert.match(py, /"update":\s*"id = @request\.auth\.id && @request\.body\.plan:isset = false"/);
  assert.match(py, /for k, v in USERS_SPEC\["rules"\]\.items\(\):\s*\n\s*patch\[f"\{k\}Rule"\] = v/);
  assert.match(py, /client\.user = @request\.auth\.id/);
});
