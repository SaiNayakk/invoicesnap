import { test } from "node:test";
import assert from "node:assert/strict";
import { parseJsonBody, resolveAppUrl, runAsOwner } from "../src/lib/api-helpers.ts";
import {
  AUTH_COOKIE_NAME,
  authCookieOptions,
  authCookieValue,
  handleLogin,
  handleRegister,
  type RegisterUserPayload,
} from "../src/lib/auth-handlers.ts";
import type { Profile } from "../src/lib/types.ts";

class FakeInputError extends Error {}

function makeOwner(): Profile {
  return {
    id: "owner1234567890",
    email: "owner@example.com",
    business_name: "Acme Designs",
    address: "",
    city: "",
    state: "",
    pincode: "",
    phone: "",
    gst_number: "",
    pan_number: "",
    upi_id: "",
    bank_name: "",
    bank_account_number: "",
    bank_ifsc: "",
    invoice_prefix: "INV",
    invoice_counter: 0,
    default_due_days: 15,
    plan: "free",
  };
}

const jsonFail = (error: string, status = 400) => Response.json({ error }, { status });

test("runAsOwner returns 401 when unauthenticated and never invokes handler", async () => {
  let called = false;
  const res = await runAsOwner(
    async () => {
      called = true;
      return Response.json({ ok: true });
    },
    {
      getOwner: async () => null,
      isInputError: (e) => e instanceof FakeInputError,
      fail: jsonFail,
    },
  );
  assert.equal(called, false);
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: "Please sign in again." });
});

test("runAsOwner passes owner through, surfaces InputError as 400, and masks unexpected errors as 500", async () => {
  const owner = makeOwner();

  const okRes = await runAsOwner(async (o) => Response.json({ id: o.id }), {
    getOwner: async () => owner,
    isInputError: (e) => e instanceof FakeInputError,
    fail: jsonFail,
  });
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), { id: owner.id });

  const inputErrRes = await runAsOwner(
    async () => {
      throw new FakeInputError("Client name is required.");
    },
    {
      getOwner: async () => owner,
      isInputError: (e) => e instanceof FakeInputError,
      fail: jsonFail,
    },
  );
  assert.equal(inputErrRes.status, 400);
  assert.deepEqual(await inputErrRes.json(), { error: "Client name is required." });

  const logged: unknown[] = [];
  const serverErrRes = await runAsOwner(
    async () => {
      throw new Error("PocketBase connection refused at 127.0.0.1:8090");
    },
    {
      getOwner: async () => owner,
      isInputError: (e) => e instanceof FakeInputError,
      fail: jsonFail,
      onError: (e) => logged.push(e),
    },
  );
  assert.equal(serverErrRes.status, 500);
  assert.deepEqual(await serverErrRes.json(), { error: "Something went wrong. Please try again." });
  assert.equal(logged.length, 1);
});

test("parseJsonBody and resolveAppUrl handle malformed payloads and trailing slashes", async () => {
  assert.deepEqual(await parseJsonBody(async () => ({ a: 1 })), { a: 1 });
  assert.deepEqual(await parseJsonBody(async () => [1, 2]), {});
  assert.deepEqual(await parseJsonBody(async () => "string"), {});
  assert.deepEqual(await parseJsonBody(async () => null), {});
  assert.deepEqual(
    await parseJsonBody(async () => {
      throw new SyntaxError("Unexpected token");
    }),
    {},
  );

  assert.equal(resolveAppUrl("https://pay.example.com/", "http://localhost:3002"), "https://pay.example.com");
  assert.equal(resolveAppUrl(undefined, "http://localhost:3002"), "http://localhost:3002");
});

test("handleLogin enforces rate limits, validates fields, normalizes email, and masks bad credentials", async () => {
  const limited = await handleLogin({ email: "a@b.com", password: "secret" }, "1.2.3.4", {
    rateLimit: () => false,
    authenticate: async () => ({ token: "t", record: {} }),
  });
  assert.deepEqual(limited, { ok: false, status: 429, error: "Too many attempts. Please wait a few minutes." });

  for (const bad of [{}, { email: "   ", password: "secret" }, { email: "a@b.com", password: "" }]) {
    const res = await handleLogin(bad, "1.2.3.4", {
      rateLimit: () => true,
      authenticate: async () => ({ token: "t", record: {} }),
    });
    assert.deepEqual(res, { ok: false, status: 400, error: "Enter your email and password." });
  }

  let receivedEmail = "";
  let receivedPassword = "";
  const okRes = await handleLogin({ email: "  Priya@Example.COM ", password: " password123 " }, "1.2.3.4", {
    rateLimit: () => true,
    authenticate: async (email, password) => {
      receivedEmail = email;
      receivedPassword = password;
      return { token: "jwt-token", record: { id: "u1" } };
    },
  });
  assert.equal(receivedEmail, "priya@example.com");
  assert.equal(receivedPassword, " password123 ");
  assert.deepEqual(okRes, { ok: true, status: 200, auth: { token: "jwt-token", record: { id: "u1" } } });

  const badCreds = await handleLogin({ email: "a@b.com", password: "wrong" }, "1.2.3.4", {
    rateLimit: () => true,
    authenticate: async () => {
      throw new Error("Failed to authenticate.");
    },
  });
  assert.deepEqual(badCreds, { ok: false, status: 401, error: "That email and password don't match." });
});

test("handleRegister enforces rate limits, validates inputs, sets defaults, and handles duplicate email", async () => {
  const limited = await handleRegister(
    { email: "a@b.com", password: "password123", business_name: "Biz" },
    "1.2.3.4",
    {
      rateLimit: () => false,
      createUser: async () => ({}),
      authenticate: async () => ({ token: "t", record: {} }),
    },
  );
  assert.deepEqual(limited, { ok: false, status: 429, error: "Too many sign-ups from here. Please try later." });

  const badEmail = await handleRegister(
    { email: "not-an-email", password: "password123", business_name: "Biz" },
    "1.2.3.4",
    {
      rateLimit: () => true,
      createUser: async () => ({}),
      authenticate: async () => ({ token: "t", record: {} }),
    },
  );
  assert.deepEqual(badEmail, { ok: false, status: 400, error: "Please enter a valid email." });

  const shortPassword = await handleRegister(
    { email: "a@b.com", password: "1234567", business_name: "Biz" },
    "1.2.3.4",
    {
      rateLimit: () => true,
      createUser: async () => ({}),
      authenticate: async () => ({ token: "t", record: {} }),
    },
  );
  assert.deepEqual(shortPassword, { ok: false, status: 400, error: "Use at least 8 characters for the password." });

  const missingBiz = await handleRegister(
    { email: "a@b.com", password: "password123", business_name: "   " },
    "1.2.3.4",
    {
      rateLimit: () => true,
      createUser: async () => ({}),
      authenticate: async () => ({ token: "t", record: {} }),
    },
  );
  assert.deepEqual(missingBiz, { ok: false, status: 400, error: "Please enter your business or trading name." });

  const createdPayloads: RegisterUserPayload[] = [];
  const longName = "  " + "A".repeat(100) + "  ";
  const created = await handleRegister(
    { email: "  User@Example.com ", password: "password123", business_name: longName },
    "1.2.3.4",
    {
      rateLimit: () => true,
      createUser: async (data) => {
        createdPayloads.push(data);
        return data;
      },
      authenticate: async (email, password) => ({ token: `tok:${email}:${password.length}`, record: { email } }),
    },
  );
  assert.equal(createdPayloads.length, 1);
  assert.deepEqual(createdPayloads[0], {
    email: "user@example.com",
    password: "password123",
    passwordConfirm: "password123",
    name: "A".repeat(80),
    business_name: "A".repeat(80),
    plan: "free",
    invoice_counter: 0,
    invoice_prefix: "INV",
    default_due_days: 15,
  });
  assert.deepEqual(created, {
    ok: true,
    status: 201,
    auth: { token: "tok:user@example.com:11", record: { email: "user@example.com" } },
  });

  const duplicate = await handleRegister(
    { email: "user@example.com", password: "password123", business_name: "Biz" },
    "1.2.3.4",
    {
      rateLimit: () => true,
      createUser: async () => {
        throw new Error("unique constraint");
      },
      authenticate: async () => ({ token: "t", record: {} }),
    },
  );
  assert.deepEqual(duplicate, { ok: false, status: 400, error: "That email may already be registered. Try signing in." });
});

test("auth cookie helpers produce expected payload and flags for login and logout", () => {
  assert.equal(AUTH_COOKIE_NAME, "pb_auth");
  assert.equal(authCookieValue("tok", { id: "u1" }), JSON.stringify({ token: "tok", model: { id: "u1" } }));
  assert.deepEqual(authCookieOptions(true), {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
  assert.deepEqual(authCookieOptions(false, 0), {
    httpOnly: true,
    secure: false,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
});
