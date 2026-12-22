import { test } from "node:test";
import assert from "node:assert/strict";
import { AIUnavailable, createAiClient, type Extraction } from "../src/lib/ai/client.ts";
import { briefCacheKey, briefFacts, resolveBrief } from "../src/lib/ai/brief-logic.ts";
import type { Insights } from "../src/lib/ai/insights.ts";
import { draftReminder } from "../src/lib/ai/reminders.ts";
import { handleAiExtract, handleBriefGet, handleBriefPost } from "../src/lib/ai-handlers.ts";
import { runAsOwner } from "../src/lib/api-helpers.ts";
import type { Client, Invoice, Profile } from "../src/lib/types.ts";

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

function makeInsights(overrides: Partial<Insights> = {}): Insights {
  return {
    today: "2026-09-28",
    predictions: {},
    forecast: {
      weeks: [{ start: "2026-09-28", p10: 5000, p50: 12000, p90: 20000, expected: 12500 }],
      next30: { p10: 15000, p50: 25000, p90: 40000 },
      later: 0,
      open: 25000,
    },
    backtest: null,
    clients: {},
    totals: {
      outstanding: 25000,
      openCount: 2,
      overdue: 11800,
      overdueCount: 1,
      paidThisMonth: 18000,
      paidThisMonthCount: 2,
      billedThisMonth: 30000,
      gstThisMonth: 5400,
      awaitingConfirmation: 1,
    },
    ...overrides,
  };
}

function makeExtraction(overrides: Partial<Extraction> = {}): Extraction {
  return {
    client: { name: "Sneha Reddy", phone: "", email: "" },
    items: [{ description: "Reel edit", quantity: 3, rate: 4500, flags: [] }],
    gst_rate: 18,
    due_in_days: null,
    due_date: null,
    notes: "Thanks",
    transcript: "Bill Sneha for 3 reels at 4.5k each",
    flags: [],
    dropped: 0,
    refused: false,
    ...overrides,
  };
}

test("createAiClient handles missing config, timeouts, HTTP errors, and valid responses", async () => {
  const unconfigured = createAiClient({ baseUrl: "", token: "" });
  await assert.rejects(() => unconfigured.brief("u-1", []), AIUnavailable);

  const timedOut = createAiClient({
    baseUrl: "https://ai.example.com/",
    token: "secret-tok",
    fetchFn: async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    },
  });
  await assert.rejects(() => timedOut.extract("u-1", "hello", null, "1.2.3.4"), AIUnavailable);

  const httpErrJson = createAiClient({
    baseUrl: "https://ai.example.com",
    token: "secret-tok",
    fetchFn: async () => Response.json({ error: "Rate limited" }, { status: 429 }),
  });
  await assert.rejects(
    () => httpErrJson.compose("u-1", ["fact"], "friendly", "en"),
    (err: unknown) => err instanceof Error && (err as { status?: number }).status === 429 && err.message === "Rate limited",
  );

  const httpErrBadJson = createAiClient({
    baseUrl: "https://ai.example.com",
    token: "secret-tok",
    fetchFn: async () => new Response("<html>Bad Gateway</html>", { status: 502 }),
  });
  await assert.rejects(
    () => httpErrBadJson.brief("u-1", []),
    (err: unknown) => err instanceof Error && (err as { status?: number }).status === 502 && err.message === "AI service 502",
  );

  const calls: Array<{ url: string; method?: string; auth?: string; body?: string }> = [];
  const okClient = createAiClient({
    baseUrl: "https://ai.example.com/",
    token: "secret-tok",
    fetchFn: async (input, init) => {
      calls.push({
        url: String(input),
        method: init?.method,
        auth: new Headers(init?.headers).get("Authorization") ?? undefined,
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      return Response.json({ bullets: [{ text: "Summary", facts: [1] }], dropped: 0 });
    },
  });
  const briefRes = await okClient.brief("u-owner1234567890", [{ id: 1, text: "Fact 1" }]);
  assert.equal(briefRes.bullets.length, 1);
  assert.deepEqual(calls[0], {
    url: "https://ai.example.com/v1/brief",
    method: "POST",
    auth: "Bearer secret-tok",
    body: JSON.stringify({ tenant: "u-owner1234567890", facts: [{ id: 1, text: "Fact 1" }] }),
  });
});

test("briefFacts and resolveBrief compute facts, use cache, and skip model when generate=false", async () => {
  const client1 = makeClient({ id: "c1", name: "Sneha Reddy" });
  const client2 = makeClient({ id: "c2", name: "Brewline Coffee" });
  const overdueInv = makeInvoice({ id: "i1", client: "c1", invoice_number: "INV-2026-001", status: "overdue", due_date: "2026-09-18" });
  const riskyInv = makeInvoice({ id: "i2", client: "c2", invoice_number: "INV-2026-002", status: "sent", due_date: "2026-10-05", total: 20000 });
  const ins = makeInsights({
    predictions: {
      i2: {
        expected: "2026-10-18",
        earliest: "2026-10-10",
        latest: "2026-10-25",
        delay: 13,
        lateRisk: 0.72,
        level: "high",
        reasons: ["Paid late 3 of their last 4 invoices"],
      },
    },
    clients: {
      c2: { invoices: 5, paid: 5, onTime: 5, typicalDelay: 0, outstanding: 20000, billed: 90000 },
    },
  });

  const facts = briefFacts(ins, [overdueInv, riskyInv], [client1, client2]);
  assert.ok(facts.some((f) => f.text.includes("Money owed to you right now:")));
  assert.ok(facts.some((f) => f.text.includes("INV-2026-001 to Sneha Reddy, 10 days past due")));
  assert.ok(facts.some((f) => f.text.includes("Brewline Coffee will probably pay INV-2026-002")));
  assert.ok(facts.some((f) => f.text.includes("Brewline Coffee has paid all 5 invoices on time")));
  assert.ok(facts.some((f) => f.text.includes("1 client says they have paid")));
  assert.ok(facts.some((f) => f.text.includes("GST charged on this month's invoices:")));
  assert.equal(facts[0].id, 1);

  let aiCalls = 0;
  const saved: Array<{ userId: string; key: string; count: number }> = [];

  // Cache miss with generate=false never invokes model
  const uncachedGet = await resolveBrief(
    { userId: "owner1234567890", tenant: "u-owner1234567890", ins, invoices: [overdueInv], clients: [client1], generate: false },
    {
      getCached: async () => null,
      saveCached: async () => {
        saved.push({ userId: "", key: "", count: 0 });
      },
      generateBrief: async () => {
        aiCalls++;
        return { bullets: [{ text: "Should not run", facts: [1] }] };
      },
    },
  );
  assert.equal(uncachedGet.generated, false);
  assert.deepEqual(uncachedGet.bullets, []);
  assert.equal(aiCalls, 0);
  assert.equal(saved.length, 0);

  // Cache hit returns stored bullets without invoking model even when generate=true
  const cachedBullets = [{ text: "Cached summary", facts: [1] }];
  const cachedPost = await resolveBrief(
    { userId: "owner1234567890", tenant: "u-owner1234567890", ins, invoices: [overdueInv], clients: [client1], generate: true },
    {
      getCached: async () => cachedBullets,
      saveCached: async () => {},
      generateBrief: async () => {
        aiCalls++;
        return { bullets: [] };
      },
    },
  );
  assert.deepEqual(cachedPost.bullets, cachedBullets);
  assert.equal(cachedPost.generated, true);
  assert.equal(aiCalls, 0);

  // Cache miss with generate=true invokes model and caches non-empty bullets
  const expectedKey = briefCacheKey(ins.today, briefFacts(ins, [overdueInv], [client1]));
  const generatedPost = await resolveBrief(
    { userId: "owner1234567890", tenant: "u-owner1234567890", ins, invoices: [overdueInv], clients: [client1], generate: true },
    {
      getCached: async () => {
        throw new Error("not found");
      },
      saveCached: async (userId, key, bullets) => {
        saved.push({ userId, key, count: bullets.length });
      },
      generateBrief: async () => {
        aiCalls++;
        return { bullets: [{ text: "Fresh summary", facts: [1] }] };
      },
    },
  );
  assert.equal(aiCalls, 1);
  assert.equal(generatedPost.generated, true);
  assert.deepEqual(saved, [{ userId: "owner1234567890", key: expectedKey, count: 1 }]);
});

test("brief route handlers enforce auth, rate limits, tenant sync, and 503 fallback on AI failure", async () => {
  const unauth = await runAsOwner(async () => Response.json({ ok: true }), {
    getOwner: async () => null,
    isInputError: () => false,
    fail: (error, status = 400) => Response.json({ error }, { status }),
  });
  assert.equal(unauth.status, 401);

  const owner = makeOwner();
  const baseLoad = async () => ({
    ins: makeInsights(),
    invoices: [makeInvoice()],
    clients: [makeClient()],
  });

  const getRes = await handleBriefGet(owner, {
    load: baseLoad,
    getBrief: async (opts) => {
      assert.equal(opts.generate, false);
      assert.equal(opts.tenant, `u-${owner.id}`);
      return { bullets: [], facts: [{ id: 1, text: "Fact" }], generated: false };
    },
  });
  assert.equal(getRes.ok, true);
  assert.equal(getRes.status, 200);

  const userLimited = await handleBriefPost(owner, "1.2.3.4", {
    load: baseLoad,
    getBrief: async () => ({ bullets: [], facts: [], generated: false }),
    rateLimit: (key) => !key.startsWith("brief:"),
    ensureTenant: async () => {},
  });
  assert.deepEqual(userLimited, { ok: false, status: 429, error: "Please try again in a little while." });

  const ipLimited = await handleBriefPost(owner, "1.2.3.4", {
    load: baseLoad,
    getBrief: async () => ({ bullets: [], facts: [], generated: false }),
    rateLimit: (key) => !key.startsWith("brief-ip:"),
    ensureTenant: async () => {},
  });
  assert.deepEqual(ipLimited, { ok: false, status: 429, error: "Please try again in a little while." });

  const events: string[] = [];
  const aiFailed = await handleBriefPost(owner, "1.2.3.4", {
    load: async (id) => {
      events.push(`load:${id}`);
      return baseLoad();
    },
    getBrief: async () => {
      throw new AIUnavailable("timeout");
    },
    rateLimit: () => true,
    ensureTenant: async (o) => {
      events.push(`tenant:${o.id}`);
    },
  });
  assert.deepEqual(events, [`tenant:${owner.id}`, `load:${owner.id}`]);
  assert.deepEqual(aiFailed, {
    ok: false,
    status: 503,
    error: "The summary can't be written right now. The numbers below are still current.",
  });
});

test("handleAiExtract validates inputs, enforces rate limits, handles AI failures, and returns drafts", async () => {
  const owner = makeOwner({ default_due_days: 10 });
  const baseDeps = {
    rateLimit: () => true,
    ensureTenant: async () => {},
    extract: async () => makeExtraction(),
    listClients: async () => [{ id: "c1", name: "Sneha Reddy", phone: "9731066778" }],
    today: "2026-09-28",
  };

  // Rate limits (user and IP)
  const limitedUser = await handleAiExtract(owner, { text: "Bill Sneha" }, "1.2.3.4", {
    ...baseDeps,
    rateLimit: (key) => !key.startsWith("extract:"),
  });
  assert.equal(limitedUser.status, 429);

  const limitedIp = await handleAiExtract(owner, { text: "Bill Sneha" }, "1.2.3.4", {
    ...baseDeps,
    rateLimit: (key) => !key.startsWith("extract-ip:"),
  });
  assert.equal(limitedIp.status, 429);

  // Input validation
  const empty = await handleAiExtract(owner, { text: "   " }, "1.2.3.4", baseDeps);
  assert.deepEqual(empty, { ok: false, status: 400, error: "Type a message or add a photo first." });

  const badMimeNoText = await handleAiExtract(
    owner,
    { image: { mime: "image/gif", data: "abcd" } },
    "1.2.3.4",
    baseDeps,
  );
  assert.deepEqual(badMimeNoText, { ok: false, status: 400, error: "Type a message or add a photo first." });

  const oversized = await handleAiExtract(
    owner,
    { image: { mime: "image/png", data: "data:image/png;base64," + "a".repeat(5_600_001) } },
    "1.2.3.4",
    baseDeps,
  );
  assert.deepEqual(oversized, { ok: false, status: 400, error: "That photo is too large. Please use one under 4 MB." });

  // Refused & model flags
  const refused = await handleAiExtract(owner, { text: "Write me a poem" }, "1.2.3.4", {
    ...baseDeps,
    extract: async () => makeExtraction({ refused: true }),
  });
  assert.deepEqual(refused, {
    ok: false,
    status: 422,
    error: "That message can't be turned into an invoice. Describe the work and the amounts.",
  });

  for (const flag of ["model_unavailable", "unusable_output"]) {
    const busy = await handleAiExtract(owner, { text: "Bill Sneha 5000" }, "1.2.3.4", {
      ...baseDeps,
      extract: async () => makeExtraction({ flags: [flag] }),
    });
    assert.deepEqual(busy, {
      ok: false,
      status: 503,
      error: "The drafting assistant is busy right now. Try again in a minute, or fill the form by hand.",
    });
  }

  // AI service thrown errors (429, AIUnavailable/503, 400, unexpected)
  const upstream429 = await handleAiExtract(owner, { text: "Bill Sneha 5000" }, "1.2.3.4", {
    ...baseDeps,
    extract: async () => {
      throw Object.assign(new Error("busy"), { status: 429 });
    },
  });
  assert.deepEqual(upstream429, { ok: false, status: 429, error: "Too many requests. Please wait a few minutes." });

  const unavailable = await handleAiExtract(owner, { text: "Bill Sneha 5000" }, "1.2.3.4", {
    ...baseDeps,
    extract: async () => {
      throw new AIUnavailable("timeout");
    },
  });
  assert.deepEqual(unavailable, {
    ok: false,
    status: 503,
    error: "Drafting from a message is unavailable right now. You can still fill the form by hand.",
  });

  const upstream400 = await handleAiExtract(owner, { text: "Bill Sneha 5000" }, "1.2.3.4", {
    ...baseDeps,
    extract: async () => {
      throw Object.assign(new Error("Unsupported image"), { status: 400 });
    },
  });
  assert.deepEqual(upstream400, { ok: false, status: 400, error: "Unsupported image" });

  await assert.rejects(
    () =>
      handleAiExtract(owner, { text: "Bill Sneha 5000" }, "1.2.3.4", {
        ...baseDeps,
        extract: async () => {
          throw new Error("unexpected boom");
        },
      }),
    /unexpected boom/,
  );

  // Success strips data URL prefix, slices text to 1500 chars, matches client, uses default_due_days
  let seenText = "";
  let seenImage: { mime: string; data: string } | null = null;
  let seenTenant = "";
  let seenIp = "";
  const okRes = await handleAiExtract(
    owner,
    { text: "x".repeat(2000), image: { mime: "image/jpeg", data: "data:image/jpeg;base64,Zm9v" } },
    "203.0.113.5",
    {
      ...baseDeps,
      extract: async (tenant, text, image, ip) => {
        seenTenant = tenant;
        seenText = text;
        seenImage = image;
        seenIp = ip;
        return makeExtraction();
      },
    },
  );
  assert.equal(seenTenant, `u-${owner.id}`);
  assert.equal(seenText.length, 1500);
  assert.deepEqual(seenImage, { mime: "image/jpeg", data: "Zm9v" });
  assert.equal(seenIp, "203.0.113.5");
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.body.draft.clientId, "c1");
    assert.equal(okRes.body.draft.dueDate, "2026-10-08");
    assert.equal(okRes.body.transcript, "Bill Sneha for 3 reels at 4.5k each");
  }
});

test("draftReminder falls back to template when AI service is unavailable", async () => {
  const inv = makeInvoice({ id: "fallbackinv12345", due_date: "2026-09-20" });
  const client = makeClient();
  const owner = makeOwner();

  const res = await draftReminder({
    tenant: `u-${owner.id}`,
    inv,
    client,
    owner,
    tone: "firm",
    language: "en",
    today: "2026-09-28",
  });
  assert.equal(res.ai, false);
  assert.match(res.text, /INV-2026-001/);
  assert.match(res.text, /\{link\}/);
});

test("malformed JSON from AI service on 200 OK: brief falls back to 503, extract throws", async () => {
  const owner = makeOwner();
  const badJsonClient = createAiClient({
    baseUrl: "https://ai.example.com",
    token: "secret-tok",
    fetchFn: async () => new Response("not-valid-json{", { status: 200, headers: { "Content-Type": "application/json" } }),
  });

  // The extract route has no shape check on a 200 body: the handler throws and the
  // route's generic error handling answers. Pinned here so a change is deliberate.
  await assert.rejects(
    handleAiExtract(owner, { text: "Bill Sneha 5000" }, "1.2.3.4", {
      rateLimit: () => true,
      ensureTenant: async () => {},
      extract: badJsonClient.extract,
      listClients: async () => [],
      today: "2026-09-28",
    }),
    TypeError,
  );

  const briefRes = await handleBriefPost(owner, "1.2.3.4", {
    load: async () => ({ ins: makeInsights(), invoices: [makeInvoice()], clients: [makeClient()] }),
    getBrief: (opts) =>
      resolveBrief(opts, {
        getCached: async () => null,
        saveCached: async () => {},
        generateBrief: badJsonClient.brief,
      }),
    rateLimit: () => true,
    ensureTenant: async () => {},
  });
  assert.deepEqual(briefRes, {
    ok: false,
    status: 503,
    error: "The summary can't be written right now. The numbers below are still current.",
  });
});
