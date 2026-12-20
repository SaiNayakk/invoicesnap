import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseTone, templateReminder, whatsappLink, withLink } from "../src/lib/ai/reminders.ts";
import { handleReminder, sendInvoice, type OwnedInvoiceRecord } from "../src/lib/invoice-workflow.ts";
import { greetName, invoiceMessage } from "../src/lib/messages.ts";
import type { Client, Invoice, InvoiceStatus, Message, Profile } from "../src/lib/types.ts";

const INV_ID = "inv123456789012";
const BASE_URL = "https://app.invoicesnap.in";

function makeOwner(overrides: Partial<Profile> = {}): Profile {
  return {
    id: "owner1234567890",
    email: "owner@studio.in",
    business_name: "Kiran Design Co",
    address: "",
    city: "Pune",
    state: "Maharashtra",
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
    phone: "97310 66778",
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
    id: INV_ID,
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

function makeRecord(invOverrides: Partial<Invoice> = {}, clientOverrides: Partial<Client> = {}): OwnedInvoiceRecord {
  return { invoice: makeInvoice(invOverrides), client: makeClient(clientOverrides), items: [], messages: [] };
}

test("greetName and invoiceMessage format personal vs business names and WhatsApp copy", () => {
  assert.equal(greetName("  Sneha Reddy  "), "Sneha");
  assert.equal(greetName("Sneha Reddy", "29ABCDE1234F1Z5"), "Sneha Reddy");
  assert.equal(greetName("Brewline Coffee"), "Brewline Coffee");
  assert.equal(greetName("Vikram Events Pvt Ltd"), "Vikram Events Pvt Ltd");
  assert.equal(greetName("A B C D"), "A B C D");

  const msg = invoiceMessage(makeInvoice(), makeClient(), makeOwner(), `${BASE_URL}/pay/${INV_ID}`);
  assert.equal(
    msg,
    [
      "Hi Sneha, here is invoice INV-2026-012 from Kiran Design Co.",
      "",
      "*Amount:* ₹5,900",
      "*Due:* 16 Sept 2026",
      "",
      `View and pay by UPI: ${BASE_URL}/pay/${INV_ID}`,
      "",
      "Thank you!",
    ].join("\n"),
  );

  const fallbackBiz = invoiceMessage(makeInvoice(), makeClient({ name: "Brewline Coffee" }), makeOwner({ business_name: "" }), "https://x/pay/1");
  assert.match(fallbackBiz, /^Hi Brewline Coffee, here is invoice INV-2026-012 from us\./);
});

test("reminder helpers choose tone, render templates, inject links, and normalize phone numbers", () => {
  assert.equal(chooseTone({ due_date: "2026-09-25", reminder_count: 0 }, "2026-09-28"), "friendly");
  assert.equal(chooseTone({ due_date: "2026-09-20", reminder_count: 0 }, "2026-09-28"), "firm");
  assert.equal(chooseTone({ due_date: "2026-09-28", reminder_count: 1 }, "2026-09-28"), "firm");
  assert.equal(chooseTone({ due_date: "2026-09-05", reminder_count: 0 }, "2026-09-28"), "final");
  assert.equal(chooseTone({ due_date: "2026-09-28", reminder_count: 2 }, "2026-09-28"), "final");

  const inv = makeInvoice({ due_date: "2026-09-20" });
  const enFirm = templateReminder(inv, makeClient(), makeOwner(), "firm", "en", "2026-09-28");
  assert.match(enFirm, /Hi Sneha, invoice INV-2026-012 for ₹5,900 was due on 20 Sept.*\{link\}/);

  const hiFriendly = templateReminder(inv, makeClient(), makeOwner(), "friendly", "hinglish", "2026-09-18");
  assert.match(hiFriendly, /20 Sept ko due hai.*\{link\}/);

  assert.equal(withLink("Pay at {link}", "https://x/p"), "Pay at https://x/p");
  assert.equal(whatsappLink("97310 66778", "Hi there!"), "https://wa.me/919731066778?text=Hi%20there!");
  assert.equal(whatsappLink("+91 97310-66778", "Hi"), "https://wa.me/919731066778?text=Hi");
});

test("sendInvoice validates ownership, closed statuses, client phone, and transitions draft -> sent", async () => {
  const owner = makeOwner();

  const notFound = await sendInvoice(owner, INV_ID, BASE_URL, {
    getInvoice: async () => null,
    setStatus: async () => {},
    logMessage: async () => {},
  });
  assert.deepEqual(notFound, { ok: false, status: 404, error: "Not found" });

  for (const closed of ["paid", "cancelled"] as InvoiceStatus[]) {
    const res = await sendInvoice(owner, INV_ID, BASE_URL, {
      getInvoice: async () => makeRecord({ status: closed }),
      setStatus: async () => {},
      logMessage: async () => {},
    });
    assert.deepEqual(res, { ok: false, status: 400, error: "This invoice is already closed." });
  }

  const noPhone = await sendInvoice(owner, INV_ID, BASE_URL, {
    getInvoice: async () => makeRecord({ status: "draft" }, { phone: "" }),
    setStatus: async () => {},
    logMessage: async () => {},
  });
  assert.deepEqual(noPhone, { ok: false, status: 400, error: "Add a phone number for Sneha Reddy first." });

  // Draft moves to sent and logs whatsapp_link
  const statusUpdates: Array<{ status: InvoiceStatus; extra?: Record<string, unknown> }> = [];
  const logged: Array<Omit<Message, "id" | "created" | "at">> = [];
  const sentDraft = await sendInvoice(owner, INV_ID, BASE_URL, {
    getInvoice: async () => makeRecord({ status: "draft" }),
    setStatus: async (_u, _id, status, extra) => {
      statusUpdates.push({ status, extra });
    },
    logMessage: async (m) => {
      logged.push(m);
    },
    now: () => "2026-09-28T09:00:00.000Z",
  });
  assert.equal(sentDraft.ok, true);
  if (sentDraft.ok) {
    assert.equal(sentDraft.body.demo, false);
    assert.ok(sentDraft.body.whatsapp.startsWith("https://wa.me/919731066778?text="));
    assert.match(sentDraft.body.text, /INV-2026-012/);
  }
  assert.deepEqual(statusUpdates, [{ status: "sent", extra: { sent_at: "2026-09-28T09:00:00.000Z" } }]);
  assert.equal(logged.length, 1);
  assert.equal(logged[0].kind, "invoice");
  assert.equal(logged[0].channel, "whatsapp_link");

  // Re-sending an already sent invoice does not call setStatus; demo user logs channel="demo"
  let statusCalled = false;
  const demoLogged: Array<Omit<Message, "id" | "created" | "at">> = [];
  const resentDemo = await sendInvoice(
    makeOwner({ email: "user@demo.invoicesnap.invalid" }),
    INV_ID,
    BASE_URL,
    {
      getInvoice: async () => makeRecord({ status: "sent" }),
      setStatus: async () => {
        statusCalled = true;
      },
      logMessage: async (m) => {
        demoLogged.push(m);
      },
    },
  );
  assert.equal(statusCalled, false);
  assert.equal(resentDemo.ok, true);
  if (resentDemo.ok) assert.equal(resentDemo.body.demo, true);
  assert.equal(demoLogged[0].channel, "demo");
});

test("handleReminder guards statuses, drafts with rate limiting, and logs sent reminders", async () => {
  const owner = makeOwner();
  const baseDeps = {
    getInvoice: async () => makeRecord({ status: "overdue", due_date: "2026-09-10", reminder_count: 1 }),
    setStatus: async () => {},
    logMessage: async () => {},
    rateLimit: () => true,
    ensureTenant: async () => {},
    draftReminder: async () => ({ text: "Please pay {link}", ai: true }),
    today: "2026-09-28",
  };

  const notFound = await handleReminder(owner, INV_ID, {}, "1.2.3.4", BASE_URL, {
    ...baseDeps,
    getInvoice: async () => null,
  });
  assert.deepEqual(notFound, { ok: false, status: 404, error: "Not found" });

  for (const blocked of ["draft", "payment_pending", "paid", "cancelled"] as InvoiceStatus[]) {
    const res = await handleReminder(owner, INV_ID, {}, "1.2.3.4", BASE_URL, {
      ...baseDeps,
      getInvoice: async () => makeRecord({ status: blocked }),
    });
    assert.deepEqual(res, { ok: false, status: 400, error: "Reminders are for invoices that are still unpaid." });
  }

  const rateLimited = await handleReminder(owner, INV_ID, {}, "1.2.3.4", BASE_URL, {
    ...baseDeps,
    rateLimit: (key) => !key.startsWith("remind:"),
  });
  assert.deepEqual(rateLimited, {
    ok: false,
    status: 429,
    error: "You've drafted a lot of reminders. Please try again in a while.",
  });

  // Draft falls back to suggested tone when given invalid tone, and substitutes {link} in preview
  const drafted = await handleReminder(
    owner,
    INV_ID,
    { tone: "aggressive", language: "hinglish" },
    "1.2.3.4",
    BASE_URL,
    baseDeps,
  );
  assert.deepEqual(drafted, {
    ok: true,
    status: 200,
    body: {
      text: "Please pay {link}",
      ai: true,
      tone: "firm",
      suggested: "firm",
      language: "hinglish",
      preview: `Please pay ${BASE_URL}/pay/${INV_ID}`,
    },
  });

  // Send mode validation
  const emptySend = await handleReminder(owner, INV_ID, { send: true, text: "   " }, "1.2.3.4", BASE_URL, baseDeps);
  assert.deepEqual(emptySend, { ok: false, status: 400, error: "The message is empty." });

  const noPhoneSend = await handleReminder(
    owner,
    INV_ID,
    { send: true, text: "Hi, please pay" },
    "1.2.3.4",
    BASE_URL,
    {
      ...baseDeps,
      getInvoice: async () => makeRecord({ status: "sent" }, { phone: "" }),
    },
  );
  assert.deepEqual(noPhoneSend, { ok: false, status: 400, error: "Add a phone number for Sneha Reddy first." });

  // Send mode appends link when absent, logs reminder, increments reminder_count
  const logged: Array<Omit<Message, "id" | "created" | "at">> = [];
  const updates: Array<{ status: InvoiceStatus; extra?: Record<string, unknown> }> = [];
  const sent = await handleReminder(
    owner,
    INV_ID,
    { send: true, text: "Friendly nudge", tone: "firm", ai: true },
    "1.2.3.4",
    BASE_URL,
    {
      ...baseDeps,
      logMessage: async (m) => {
        logged.push(m);
      },
      setStatus: async (_u, _id, status, extra) => {
        updates.push({ status, extra });
      },
      now: () => "2026-09-28T15:00:00.000Z",
    },
  );
  const expectedLink = `${BASE_URL}/pay/${INV_ID}`;
  assert.equal(sent.ok, true);
  if (sent.ok && "whatsapp" in sent.body) {
    assert.equal(sent.body.whatsapp, whatsappLink("97310 66778", `Friendly nudge\n\n${expectedLink}`));
  }
  assert.equal(logged.length, 1);
  assert.equal(logged[0].kind, "reminder");
  assert.equal(logged[0].tone, "firm");
  assert.equal(logged[0].ai_written, true);
  assert.equal(logged[0].body, `Friendly nudge\n\n${expectedLink}`);
  assert.deepEqual(updates, [
    {
      status: "overdue",
      extra: { reminder_count: 2, last_reminder_at: "2026-09-28T15:00:00.000Z" },
    },
  ]);
});
