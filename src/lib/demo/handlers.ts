import type { AuthSession } from "../auth-handlers.ts";
import { isDemoUser } from "../invoice-state.ts";
import type { ActionResult } from "../invoice-workflow.ts";
import type { Profile } from "../types.ts";
import { ForwardLimit, type ForwardResult } from "./forward-logic.ts";
import { SANDBOX_TTL_MIN, SandboxLimit } from "./sandbox-logic.ts";

export interface DemoStartDeps {
  isProduction: boolean;
  rateLimit: (key: string, limit: number, windowMs: number) => boolean;
  createSandbox: (ip: string) => Promise<{ auth: AuthSession; expiresAt: Date }>;
  onError?: (err: unknown) => void;
}

export async function handleDemoStart(
  ip: string,
  deps: DemoStartDeps,
): Promise<ActionResult<{ expiresAt: string; auth: AuthSession; maxAgeSeconds: number }>> {
  if (deps.isProduction && !deps.rateLimit(`demo-start:${ip}`, 3, 10 * 60_000)) {
    return { ok: false, status: 429, error: "Please wait a few minutes before starting another demo." };
  }
  try {
    const { auth, expiresAt } = await deps.createSandbox(ip);
    return {
      ok: true,
      status: 200,
      body: {
        expiresAt: expiresAt.toISOString(),
        auth,
        maxAgeSeconds: SANDBOX_TTL_MIN * 60,
      },
    };
  } catch (err) {
    if (err instanceof SandboxLimit) return { ok: false, status: 429, error: err.message };
    (deps.onError ?? console.error)("demo start failed", err);
    return { ok: false, status: 500, error: "Couldn't start the demo right now. Please try again." };
  }
}

export function isClaimRateLimited(
  ip: string,
  rateLimit: (key: string, limit: number, windowMs: number) => boolean,
): boolean {
  return !rateLimit(`claim:${ip}`, 5, 10 * 60_000);
}

export interface DemoClaimDeps {
  claimSandbox: (userId: string, email: string, password: string, name: string) => Promise<AuthSession>;
  onError?: (err: unknown) => void;
}

export async function handleDemoClaim(
  owner: Profile,
  body: Record<string, unknown>,
  deps: DemoClaimDeps,
): Promise<ActionResult<{ auth: AuthSession }>> {
  if (!isDemoUser(owner)) return { ok: false, status: 403, error: "Nothing to keep." };
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.endsWith(".invalid")) {
    return { ok: false, status: 400, error: "Please enter a valid email." };
  }
  if (password.length < 8) {
    return { ok: false, status: 400, error: "Password must be at least 8 characters." };
  }
  if (!name) {
    return { ok: false, status: 400, error: "Please enter your business name." };
  }
  try {
    const auth = await deps.claimSandbox(owner.id, email, password, name);
    return { ok: true, status: 200, body: { auth } };
  } catch (err) {
    (deps.onError ?? console.error)("claim failed", err);
    return {
      ok: false,
      status: 400,
      error:
        err instanceof Error && /email/i.test(err.message)
          ? "That email is already registered. Please sign in instead."
          : "Couldn't save your account. Please try again.",
    };
  }
}

export interface DemoForwardDeps {
  rateLimit: (key: string, limit: number, windowMs: number) => boolean;
  fastForward: (owner: Profile) => Promise<ForwardResult>;
}

export async function handleDemoForward(
  owner: Profile,
  deps: DemoForwardDeps,
): Promise<ActionResult<ForwardResult>> {
  if (!isDemoUser(owner)) return { ok: false, status: 403, error: "Only available in the live demo." };
  if (!deps.rateLimit(`forward:${owner.id}`, 1, 3_000)) {
    return { ok: false, status: 429, error: "One week at a time, please." };
  }
  try {
    return { ok: true, status: 200, body: await deps.fastForward(owner) };
  } catch (err) {
    if (err instanceof ForwardLimit) return { ok: false, status: 400, error: err.message };
    throw err;
  }
}

export interface DemoPhoneMessageRow {
  id: string;
  client: string;
  invoice: string;
  kind: string;
  body: string;
  at: string;
  ai_written: boolean;
}

export interface DemoPhoneClientRow {
  id: string;
  name: string;
  phone: string;
}

export interface DemoPhoneChat {
  id: string;
  name: string;
  phone: string;
  messages: Array<{
    id: string;
    kind: string;
    body: string;
    at: string;
    invoice: string;
    ai: boolean;
  }>;
}

export interface DemoPhoneDeps {
  loadPhoneData: (userId: string, sinceIso: string) => Promise<{
    messages: DemoPhoneMessageRow[];
    clients: DemoPhoneClientRow[];
  }>;
  nowMs?: () => number;
}

export async function handleDemoPhone(
  owner: Profile,
  deps: DemoPhoneDeps,
): Promise<ActionResult<{ business: string; chats: DemoPhoneChat[] }>> {
  if (!isDemoUser(owner)) return { ok: false, status: 403, error: "Only available in the live demo." };
  const since = new Date((deps.nowMs ?? Date.now)() - 45 * 86_400_000).toISOString();
  const { messages, clients } = await deps.loadPhoneData(owner.id, since);
  const chats = clients
    .map((c) => {
      const ms = messages.filter((m) => m.client === c.id).sort((a, b) => (a.at < b.at ? -1 : 1));
      return {
        id: c.id,
        name: c.name,
        phone: c.phone,
        messages: ms.map((m) => ({
          id: m.id,
          kind: m.kind,
          body: m.body,
          at: m.at,
          invoice: m.invoice,
          ai: m.ai_written,
        })),
      };
    })
    .filter((c) => c.messages.length)
    .sort((a, b) => (a.messages.at(-1)!.at < b.messages.at(-1)!.at ? 1 : -1));
  return { ok: true, status: 200, body: { business: owner.business_name, chats } };
}
