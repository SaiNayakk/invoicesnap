export const AUTH_COOKIE_NAME = "pb_auth";
export const DEFAULT_AUTH_COOKIE_MAX_AGE = 60 * 60 * 24 * 30;

export function authCookieValue(token: string, record: unknown): string {
  return JSON.stringify({ token, model: record });
}

export function authCookieOptions(isProd: boolean, maxAgeSeconds = DEFAULT_AUTH_COOKIE_MAX_AGE) {
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeSeconds,
  };
}

export interface AuthSession {
  token: string;
  record: unknown;
}

export type AuthActionResult =
  | { ok: true; status: number; auth: AuthSession }
  | { ok: false; status: number; error: string };

export interface LoginDeps {
  rateLimit: (key: string, limit: number, windowMs: number) => boolean;
  authenticate: (email: string, password: string) => Promise<AuthSession>;
}

export async function handleLogin(
  body: Record<string, unknown>,
  ip: string,
  deps: LoginDeps,
): Promise<AuthActionResult> {
  if (!deps.rateLimit(`login:${ip}`, 10, 10 * 60_000)) {
    return { ok: false, status: 429, error: "Too many attempts. Please wait a few minutes." };
  }
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !password) {
    return { ok: false, status: 400, error: "Enter your email and password." };
  }
  try {
    const auth = await deps.authenticate(email, password);
    return { ok: true, status: 200, auth };
  } catch {
    return { ok: false, status: 401, error: "That email and password don't match." };
  }
}

export interface RegisterUserPayload {
  email: string;
  password: string;
  passwordConfirm: string;
  name: string;
  business_name: string;
  plan: "free";
  invoice_counter: 0;
  invoice_prefix: "INV";
  default_due_days: 15;
}

export interface RegisterDeps {
  rateLimit: (key: string, limit: number, windowMs: number) => boolean;
  createUser: (data: RegisterUserPayload) => Promise<unknown>;
  authenticate: (email: string, password: string) => Promise<AuthSession>;
}

export async function handleRegister(
  body: Record<string, unknown>,
  ip: string,
  deps: RegisterDeps,
): Promise<AuthActionResult> {
  if (!deps.rateLimit(`register:${ip}`, 5, 60 * 60_000)) {
    return { ok: false, status: 429, error: "Too many sign-ups from here. Please try later." };
  }
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const businessName = typeof body.business_name === "string" ? body.business_name.trim().slice(0, 80) : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.endsWith(".invalid")) {
    return { ok: false, status: 400, error: "Please enter a valid email." };
  }
  if (password.length < 8) {
    return { ok: false, status: 400, error: "Use at least 8 characters for the password." };
  }
  if (!businessName) {
    return { ok: false, status: 400, error: "Please enter your business or trading name." };
  }
  try {
    await deps.createUser({
      email,
      password,
      passwordConfirm: password,
      name: businessName,
      business_name: businessName,
      plan: "free",
      invoice_counter: 0,
      invoice_prefix: "INV",
      default_due_days: 15,
    });
  } catch {
    return { ok: false, status: 400, error: "That email may already be registered. Try signing in." };
  }
  const auth = await deps.authenticate(email, password);
  return { ok: true, status: 201, auth };
}
