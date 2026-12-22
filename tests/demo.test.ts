import { test } from "node:test";
import assert from "node:assert/strict";
import { runAsOwner } from "../src/lib/api-helpers.ts";
import {
  handleDemoClaim,
  handleDemoForward,
  handleDemoPhone,
  handleDemoStart,
  isClaimRateLimited,
} from "../src/lib/demo/handlers.ts";
import {
  fastForwardWithStore,
  ForwardLimit,
  shiftDay,
  shiftIso,
  type ForwardStore,
} from "../src/lib/demo/forward-logic.ts";
import {
  atIST,
  claimSandboxWithStore,
  cleanupExpiredWithDeps,
  createSandboxWithStore,
  hashIp,
  MAX_ACTIVE,
  SANDBOX_TTL_MIN,
  SandboxLimit,
  type DemoSessionRecord,
  type SandboxStore,
  type SimState,
} from "../src/lib/demo/sandbox-logic.ts";
import { DEMO_CLIENTS } from "../src/lib/demo/simulate.ts";
import type { Client, Invoice, Profile } from "../src/lib/types.ts";

function makeProfile(overrides: Partial<Profile> = {}): Profile {
  return {
    id: "demo12345678901",
    email: "demo-abc123@demo.invoicesnap.invalid",
    business_name: "Northlight Studio",
    address: "",
    city: "Bengaluru",
    state: "Karnataka",
    pincode: "560001",
    phone: "9845012345",
    gst_number: "",
    pan_number: "",
    upi_id: "northlight@okaxis",
    bank_name: "",
    bank_account_number: "",
    bank_ifsc: "",
    invoice_prefix: "NLS",
    invoice_counter: 10,
    default_due_days: 15,
    plan: "pro",
    ...overrides,
  };
}

function makeBaseSandboxStore(overrides: Partial<SandboxStore> = {}): SandboxStore {
  return {
    listExpiredSessions: async () => [],
    deleteTenant: async () => {},
    deleteUser: async () => {},
    deleteSession: async () => {},
    countRecentSessions: async () => 0,
    countActiveSessions: async () => 0,
    createDemoUser: async () => ({ id: "demouser1234567" }),
    createDemoSession: async () => ({ id: "session12345678" }),
    createClientsBatch: async (rows) => rows.map((_, i) => `client_${i}`),
    updateUserCounter: async () => {},
    createInvoicesBatch: async (rows) => rows.map((_, i) => `inv_${i}`),
    createDetailsBatch: async () => {},
    updateSessionSim: async () => {},
    authenticate: async (email) => ({ token: "demo-jwt", record: makeProfile({ email }) }),
    ensureTenant: async () => {},
    warmInsights: async () => {},
    getSession: async () => ({ id: "session12345678", user_id: "demouser1234567", days_forwarded: 0 }),
    updateUserClaim: async () => {},
    listSimulatedClients: async () => [],
    listUserInvoicesForClaim: async () => [],
    deleteClient: async () => {},
    deleteInvoice: async () => {},
    listUserBriefIds: async () => [],
    deleteBrief: async () => {},
    markSessionClaimed: async () => {},
    invalidateInsights: () => {},
    ...overrides,
  };
}

test("handleDemoStart enforces production-only rate limits and maps SandboxLimit vs unexpected errors", async () => {
  const limitedProd = await handleDemoStart("1.2.3.4", {
    isProduction: true,
    rateLimit: () => false,
    createSandbox: async () => ({ auth: { token: "t", record: {} }, expiresAt: new Date() }),
  });
  assert.deepEqual(limitedProd, {
    ok: false,
    status: 429,
    error: "Please wait a few minutes before starting another demo.",
  });

  // Non-production bypasses route rate limiter
  const devOk = await handleDemoStart("1.2.3.4", {
    isProduction: false,
    rateLimit: () => false,
    createSandbox: async () => ({
      auth: { token: "tok", record: { id: "u1" } },
      expiresAt: new Date("2026-09-28T10:45:00.000Z"),
    }),
  });
  assert.equal(devOk.ok, true);
  if (devOk.ok) {
    assert.equal(devOk.body.expiresAt, "2026-09-28T10:45:00.000Z");
    assert.equal(devOk.body.maxAgeSeconds, SANDBOX_TTL_MIN * 60);
    assert.equal(devOk.body.auth.token, "tok");
  }

  const limitErr = await handleDemoStart("1.2.3.4", {
    isProduction: false,
    rateLimit: () => true,
    createSandbox: async () => {
      throw new SandboxLimit("The live demo is busy right now. Please try again in a few minutes.");
    },
  });
  assert.deepEqual(limitErr, {
    ok: false,
    status: 429,
    error: "The live demo is busy right now. Please try again in a few minutes.",
  });

  const logged: unknown[] = [];
  const serverErr = await handleDemoStart("1.2.3.4", {
    isProduction: false,
    rateLimit: () => true,
    createSandbox: async () => {
      throw new Error("PB down");
    },
    onError: (err) => logged.push(err),
  });
  assert.equal(logged.length, 1);
  assert.deepEqual(serverErr, {
    ok: false,
    status: 500,
    error: "Couldn't start the demo right now. Please try again.",
  });
});

test("cleanupExpiredWithDeps removes tenants, users, and sessions while tolerating errors", async () => {
  const deleted: string[] = [];
  const count = await cleanupExpiredWithDeps({
    listExpiredSessions: async () => [
      { id: "s1", user_id: "user12345678901" },
      { id: "s2" },
    ],
    deleteTenant: async (t) => {
      deleted.push(`tenant:${t}`);
      throw new Error("ai down");
    },
    deleteUser: async (id) => {
      deleted.push(`user:${id}`);
    },
    deleteSession: async (id) => {
      deleted.push(`session:${id}`);
    },
    now: () => new Date("2026-09-28T10:00:00.000Z"),
  });
  assert.equal(count, 2);
  assert.deepEqual(deleted, [
    "tenant:u-user12345678901",
    "user:user12345678901",
    "session:s1",
    "session:s2",
  ]);
});

test("createSandboxWithStore enforces quotas, seeds demo data, and rolls back user on failure", async () => {
  await assert.rejects(
    () =>
      createSandboxWithStore(
        "1.2.3.4",
        makeBaseSandboxStore({ countRecentSessions: async () => 5 }),
        { isProd: true },
      ),
    SandboxLimit,
  );

  await assert.rejects(
    () =>
      createSandboxWithStore(
        "1.2.3.4",
        makeBaseSandboxStore({ countActiveSessions: async () => MAX_ACTIVE }),
        { isProd: false },
      ),
    SandboxLimit,
  );

  // Rollback deletes the created user if seeding fails
  const rolledBack: string[] = [];
  await assert.rejects(
    () =>
      createSandboxWithStore(
        "1.2.3.4",
        makeBaseSandboxStore({
          createDemoUser: async () => ({ id: "tempuser1234567" }),
          createClientsBatch: async () => {
            throw new Error("seed failed");
          },
          deleteUser: async (id) => {
            rolledBack.push(id);
          },
        }),
      ),
    /seed failed/,
  );
  assert.deepEqual(rolledBack, ["tempuser1234567"]);

  // Happy path seeds 14 clients, updates counter, stores sim state, ensures tenant
  let createdUserEmail = "";
  let sessionIpHash = "";
  let clientCount = 0;
  let invoiceCount = 0;
  let detailCount = 0;
  let updatedCounter = -1;
  let savedSim: SimState | null = null;
  let syncedTenantId = "";
  const now = new Date("2026-09-28T10:00:00.000Z");

  const result = await createSandboxWithStore(
    "203.0.113.10",
    makeBaseSandboxStore({
      createDemoUser: async (data) => {
        createdUserEmail = String(data.email);
        assert.equal(data.plan, "pro");
        assert.equal(data.invoice_counter, 0);
        return { id: "demo12345678901" };
      },
      createDemoSession: async (data) => {
        sessionIpHash = String(data.ip_hash);
        assert.equal(data.claimed, false);
        assert.equal(data.days_forwarded, 0);
        return { id: "sess12345678901" };
      },
      createClientsBatch: async (rows) => {
        clientCount = rows.length;
        return rows.map((_, i) => `c_${i}`);
      },
      updateUserCounter: async (_uid, counter) => {
        updatedCounter = counter;
      },
      createInvoicesBatch: async (rows) => {
        invoiceCount += rows.length;
        return rows.map((_, i) => `inv_${invoiceCount}_${i}`);
      },
      createDetailsBatch: async (rows) => {
        detailCount += rows.length;
      },
      updateSessionSim: async (_sid, sim) => {
        savedSim = sim;
      },
      ensureTenant: async (owner) => {
        syncedTenantId = owner.id;
      },
      warmInsights: async () => {
        throw new Error("insights warming failure is non-fatal");
      },
    }),
    {
      isProd: true,
      demoSecret: "s3cret",
      now: () => now,
      today: "2026-09-28",
      random: () => 0.42,
      code: () => "abc123def4",
      password: () => "pw-123",
    },
  );

  assert.equal(createdUserEmail, "demo-abc123def4@demo.invoicesnap.invalid");
  assert.equal(sessionIpHash, hashIp("203.0.113.10", "s3cret"));
  assert.equal(clientCount, DEMO_CLIENTS.length);
  assert.ok(invoiceCount > 0);
  assert.ok(detailCount >= invoiceCount);
  assert.ok(updatedCounter > 0);
  assert.ok(savedSim && Object.keys((savedSim as SimState).clients).length === DEMO_CLIENTS.length);
  assert.equal(syncedTenantId, "demo12345678901");
  assert.equal(result.expiresAt.toISOString(), new Date(now.getTime() + SANDBOX_TTL_MIN * 60_000).toISOString());
  assert.equal(atIST("2026-09-28", 11, 30), "2026-09-28T06:00:00.000Z");
});

test("handleDemoClaim and claimSandboxWithStore validate inputs, protect real users, and preserve visitor work", async () => {
  assert.equal(isClaimRateLimited("1.2.3.4", () => false), true);
  assert.equal(isClaimRateLimited("1.2.3.4", () => true), false);

  const realUser = makeProfile({ email: "real@studio.in" });
  assert.deepEqual(
    await handleDemoClaim(realUser, { email: "a@b.com", password: "password123", name: "Biz" }, { claimSandbox: async () => ({ token: "", record: {} }) }),
    { ok: false, status: 403, error: "Nothing to keep." },
  );

  const demoUser = makeProfile();
  const dummyDeps = { claimSandbox: async () => ({ token: "t", record: {} }) };
  assert.deepEqual(
    await handleDemoClaim(demoUser, { email: "bad@foo.invalid", password: "password123", name: "Biz" }, dummyDeps),
    { ok: false, status: 400, error: "Please enter a valid email." },
  );
  assert.deepEqual(
    await handleDemoClaim(demoUser, { email: "me@studio.in", password: "short", name: "Biz" }, dummyDeps),
    { ok: false, status: 400, error: "Password must be at least 8 characters." },
  );
  assert.deepEqual(
    await handleDemoClaim(demoUser, { email: "me@studio.in", password: "password123", name: "   " }, dummyDeps),
    { ok: false, status: 400, error: "Please enter your business name." },
  );

  const dupEmail = await handleDemoClaim(
    demoUser,
    { email: "me@studio.in", password: "password123", name: "My Studio" },
    {
      claimSandbox: async () => {
        throw new Error("Validation failed: email must be unique");
      },
      onError: () => {},
    },
  );
  assert.deepEqual(dupEmail, { ok: false, status: 400, error: "That email is already registered. Please sign in instead." });

  const genericErr = await handleDemoClaim(
    demoUser,
    { email: "me@studio.in", password: "password123", name: "My Studio" },
    {
      claimSandbox: async () => {
        throw new Error("network timeout");
      },
      onError: () => {},
    },
  );
  assert.deepEqual(genericErr, { ok: false, status: 400, error: "Couldn't save your account. Please try again." });

  // claimSandboxWithStore keeps simulated client with visitor's manual invoice, deletes its simulated invoices, deletes unused simulated clients and briefs
  await assert.rejects(
    () => claimSandboxWithStore("u1", "a@b.com", "pw123456", "Biz", makeBaseSandboxStore({ getSession: async () => null })),
    /no session/,
  );

  const deletedClients: string[] = [];
  const deletedInvoices: string[] = [];
  const deletedBriefs: string[] = [];
  const events: string[] = [];
  const auth = await claimSandboxWithStore(
    demoUser.id,
    "kavya@northlight.in",
    "password123",
    "Northlight Design",
    makeBaseSandboxStore({
      getSession: async () => ({ id: "sess1", user_id: demoUser.id }),
      updateUserClaim: async (_uid, data) => {
        assert.equal(data.plan, "free");
        assert.equal(data.email, "kavya@northlight.in");
        events.push("user-updated");
      },
      listSimulatedClients: async () => [{ id: "sim_unused" }, { id: "sim_used_by_visitor" }],
      listUserInvoicesForClaim: async () => [
        { id: "sim_inv_1", client: "sim_unused", source: "simulated" },
        { id: "sim_inv_2", client: "sim_used_by_visitor", source: "simulated" },
        { id: "visitor_inv", client: "sim_used_by_visitor", source: "manual" },
      ],
      deleteClient: async (id) => {
        deletedClients.push(id);
      },
      deleteInvoice: async (id) => {
        deletedInvoices.push(id);
      },
      listUserBriefIds: async () => ["brief_1"],
      deleteBrief: async (id) => {
        deletedBriefs.push(id);
      },
      markSessionClaimed: async (id) => {
        events.push(`claimed:${id}`);
      },
      invalidateInsights: (uid) => {
        events.push(`invalidated:${uid}`);
      },
      authenticate: async (email) => ({ token: "real-jwt", record: { email } }),
    }),
  );

  assert.deepEqual(deletedClients, ["sim_unused"]);
  assert.deepEqual(deletedInvoices, ["sim_inv_2"]);
  assert.deepEqual(deletedBriefs, ["brief_1"]);
  assert.deepEqual(events, ["user-updated", "claimed:sess1", `invalidated:${demoUser.id}`]);
  assert.equal(auth.token, "real-jwt");
});

test("handleDemoForward and fastForwardWithStore enforce auth, cooldown, 6-week limit, date shifting, and events", async () => {
  const realUser = makeProfile({ email: "real@studio.in" });
  assert.deepEqual(
    await handleDemoForward(realUser, { rateLimit: () => true, fastForward: async () => ({} as never) }),
    { ok: false, status: 403, error: "Only available in the live demo." },
  );

  const demoUser = makeProfile();
  assert.deepEqual(
    await handleDemoForward(demoUser, { rateLimit: () => false, fastForward: async () => ({} as never) }),
    { ok: false, status: 429, error: "One week at a time, please." },
  );

  assert.deepEqual(
    await handleDemoForward(demoUser, {
      rateLimit: () => true,
      fastForward: async () => {
        throw new ForwardLimit("That's six weeks already. Start a fresh demo to go again.");
      },
    }),
    { ok: false, status: 400, error: "That's six weeks already. Start a fresh demo to go again." },
  );

  // Date shifting helpers
  assert.equal(shiftDay("2026-09-28"), "2026-09-21");
  assert.equal(shiftDay(""), "");
  assert.equal(shiftIso("2026-09-28T10:00:00.000Z"), "2026-09-21T10:00:00.000Z");
  assert.equal(shiftIso(""), "");

  const baseForwardStore: ForwardStore = {
    getSession: async () => null,
    invalidateInsights: () => {},
    getInsights: async () => ({
      today: "2026-09-28",
      predictions: {},
      forecast: { weeks: [{ start: "2026-09-28", p10: 5000, p50: 10000, p90: 18000, expected: 11000 }], next30: { p10: 0, p50: 0, p90: 0 }, later: 0, open: 10000 },
      backtest: null,
      clients: {},
      totals: { outstanding: 0, openCount: 0, overdue: 0, overdueCount: 0, paidThisMonth: 0, paidThisMonthCount: 0, billedThisMonth: 0, gstThisMonth: 0, awaitingConfirmation: 0 },
    }),
    listShiftRecords: async () => ({ invoices: [], messages: [] }),
    applyShifts: async () => {},
    listInvoices: async () => [],
    listClients: async () => [],
    getUserCounterAndPrefix: async () => ({ invoice_counter: 5, invoice_prefix: "NLS" }),
    createInvoice: async () => ({ id: "new_inv_1", total: 21240 }),
    updateUserCounter: async () => {},
    applyWeekBatch: async () => {},
    updateSessionDaysForwarded: async () => {},
    today: "2026-09-28",
  };

  await assert.rejects(() => fastForwardWithStore(demoUser, baseForwardStore), /not a demo/);

  await assert.rejects(
    () =>
      fastForwardWithStore(demoUser, {
        ...baseForwardStore,
        getSession: async (): Promise<DemoSessionRecord> => ({ id: "s1", days_forwarded: 42 }),
      }),
    ForwardLimit,
  );

  // Full fast-forward week simulation: shifts records, marks paid or late, creates monthly retainer invoice
  const sim: SimState = {
    seed: 123,
    clients: {
      c_fast: { habit: { delay: -1, spread: 1, slip: 0 }, terms: 7, perMonth: 1.5, key: "brewline" },
      c_slow: { habit: { delay: 40, spread: 1, slip: 0 }, terms: 15, perMonth: 0.5, key: "urbannest" },
    },
  };
  const clients: Client[] = [
    {
      id: "c_fast",
      user: demoUser.id,
      name: "Brewline Coffee",
      phone: "9880011223",
      email: "accounts@brewline.example",
      address: "",
      city: "Bengaluru",
      state: "Karnataka",
      pincode: "",
      gst_number: DEMO_CLIENTS[0].gst_number,
      notes: "",
      created: "2026-08-01T00:00:00Z",
    },
    {
      id: "c_slow",
      user: demoUser.id,
      name: "UrbanNest Realty",
      phone: "9886088990",
      email: "projects@urbannest.example",
      address: "",
      city: "Bengaluru",
      state: "Karnataka",
      pincode: "",
      gst_number: DEMO_CLIENTS[7].gst_number,
      notes: "",
      created: "2026-08-01T00:00:00Z",
    },
  ];
  const shiftedInvoices: Invoice[] = [
    {
      id: "inv_fast",
      user: demoUser.id,
      client: "c_fast",
      invoice_number: "NLS-2026-004",
      status: "sent",
      invoice_date: "2026-09-01",
      due_date: "2026-09-25",
      subtotal: 18000,
      gst_rate: 18,
      cgst_amount: 1620,
      sgst_amount: 1620,
      igst_amount: 0,
      gst_amount: 3240,
      total: 21240,
      supply_type: "intra",
      notes: "",
      terms: "",
      sent_at: "2026-09-01T05:30:00.000Z",
      paid_at: "",
      claimed_at: "",
      reminder_count: 0,
      last_reminder_at: "",
      created: "2026-09-01T05:30:00.000Z",
    },
    {
      id: "inv_slow",
      user: demoUser.id,
      client: "c_slow",
      invoice_number: "NLS-2026-005",
      status: "sent",
      invoice_date: "2026-09-09",
      due_date: "2026-09-24",
      subtotal: 35000,
      gst_rate: 18,
      cgst_amount: 3150,
      sgst_amount: 3150,
      igst_amount: 0,
      gst_amount: 6300,
      total: 41300,
      supply_type: "intra",
      notes: "",
      terms: "",
      sent_at: "2026-09-09T05:30:00.000Z",
      paid_at: "",
      claimed_at: "",
      reminder_count: 0,
      last_reminder_at: "",
      created: "2026-09-09T05:30:00.000Z",
    },
  ];

  let recordedShiftCount = 0;
  let newDaysForwarded = 0;
  let updatedCounter = 0;
  let createdRetainerCount = 0;
  let invalidations = 0;
  const batchKinds: string[] = [];

  const forwardRes = await fastForwardWithStore(demoUser, {
    ...baseForwardStore,
    getSession: async () => ({ id: "sess1", days_forwarded: 7, sim }),
    invalidateInsights: () => {
      invalidations++;
    },
    getInsights: async () => ({
      today: "2026-09-28",
      predictions: {
        inv_fast: { expected: "2026-09-25", earliest: "2026-09-23", latest: "2026-09-27", delay: 0, lateRisk: 0.1, level: "low", reasons: [] },
        inv_slow: { expected: "2026-10-20", earliest: "2026-10-10", latest: "2026-11-01", delay: 26, lateRisk: 0.85, level: "high", reasons: [] },
      },
      forecast: { weeks: [{ start: "2026-09-28", p10: 10000, p50: 21240, p90: 40000, expected: 21240 }], next30: { p10: 0, p50: 0, p90: 0 }, later: 0, open: 62540 },
      backtest: null,
      clients: {},
      totals: { outstanding: 62540, openCount: 2, overdue: 0, overdueCount: 0, paidThisMonth: 0, paidThisMonthCount: 0, billedThisMonth: 0, gstThisMonth: 0, awaitingConfirmation: 0 },
    }),
    listShiftRecords: async () => ({
      invoices: [
        {
          id: "inv_fast",
          invoice_date: "2026-09-08",
          due_date: "2026-10-02",
          sent_at: "2026-09-08T05:30:00.000Z",
          paid_at: "",
          claimed_at: "",
          last_reminder_at: "",
        },
      ],
      messages: [{ id: "m1", at: "", created: "2026-09-08 05:30:00Z" }],
    }),
    applyShifts: async (ops) => {
      recordedShiftCount = ops.length;
      assert.equal(ops[0][2].invoice_date, "2026-09-01");
      assert.equal(ops[1][2].at, "2026-09-01T05:30:00.000Z");
    },
    listInvoices: async () => shiftedInvoices,
    listClients: async () => clients,
    createInvoice: async (data) => {
      createdRetainerCount++;
      assert.equal(data.invoice_number, "NLS-2026-006");
      return { id: "inv_retainer_1", total: Number(data.total) };
    },
    updateUserCounter: async (_uid, counter) => {
      updatedCounter = counter;
    },
    applyWeekBatch: async (ops) => {
      for (const op of ops) batchKinds.push(`${op.type}:${op.collection}`);
    },
    updateSessionDaysForwarded: async (_sid, days) => {
      newDaysForwarded = days;
    },
  });

  assert.equal(invalidations, 2);
  assert.equal(recordedShiftCount, 2);
  assert.equal(createdRetainerCount, 1);
  assert.equal(updatedCounter, 6);
  assert.equal(newDaysForwarded, 14);
  assert.equal(forwardRes.daysForwarded, 14);
  assert.equal(forwardRes.received, 21240);
  assert.equal(forwardRes.flaggedLate, 1);
  assert.equal(forwardRes.flaggedLatePaid, 0);
  assert.equal(forwardRes.onTimeExpected, 1);
  assert.equal(forwardRes.onTimeExpectedPaid, 1);
  assert.deepEqual(
    forwardRes.events.map((e) => e.kind),
    ["paid", "late", "new"],
  );
  assert.ok(batchKinds.includes("update:invoices"));
  assert.ok(batchKinds.includes("create:invoice_items"));
  assert.ok(batchKinds.includes("create:invoice_messages"));
});

test("handleDemoPhone enforces auth, demo-only access, 45-day window, and chat/message sorting", async () => {
  const unauth = await runAsOwner(async () => Response.json({ ok: true }), {
    getOwner: async () => null,
    isInputError: () => false,
    fail: (error, status = 400) => Response.json({ error }, { status }),
  });
  assert.equal(unauth.status, 401);

  const realUser = makeProfile({ email: "real@studio.in" });
  assert.deepEqual(
    await handleDemoPhone(realUser, { loadPhoneData: async () => ({ messages: [], clients: [] }) }),
    { ok: false, status: 403, error: "Only available in the live demo." },
  );

  const demoUser = makeProfile({ business_name: "Northlight Studio" });
  let capturedSince = "";
  const nowMs = Date.parse("2026-09-28T10:00:00.000Z");
  const res = await handleDemoPhone(demoUser, {
    nowMs: () => nowMs,
    loadPhoneData: async (userId, since) => {
      assert.equal(userId, demoUser.id);
      capturedSince = since;
      return {
        clients: [
          { id: "c1", name: "Brewline Coffee", phone: "9880011223" },
          { id: "c2", name: "Silent Client", phone: "9880011224" },
          { id: "c3", name: "Sneha Reddy", phone: "9731066778" },
        ],
        messages: [
          { id: "m2", client: "c1", invoice: "i1", kind: "client_reply", body: "Paid!", at: "2026-09-25T10:00:00Z", ai_written: false },
          { id: "m1", client: "c1", invoice: "i1", kind: "invoice", body: "Here is inv", at: "2026-09-20T10:00:00Z", ai_written: false },
          { id: "m3", client: "c3", invoice: "i2", kind: "reminder", body: "Reminder", at: "2026-09-27T12:00:00Z", ai_written: true },
        ],
      };
    },
  });

  assert.equal(capturedSince, new Date(nowMs - 45 * 86_400_000).toISOString());
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.body.business, "Northlight Studio");
    assert.deepEqual(
      res.body.chats.map((c) => c.id),
      ["c3", "c1"],
    );
    assert.deepEqual(
      res.body.chats[1].messages.map((m) => m.id),
      ["m1", "m2"],
    );
    assert.equal(res.body.chats[0].messages[0].ai, true);
  }
});
