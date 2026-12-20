import { AIUnavailable, type Extraction } from "./ai/client.ts";
import { buildDraft, type Draft, type DraftClient } from "./ai/draft.ts";
import { resolveBrief, type Brief, type BriefStoreDeps } from "./ai/brief-logic.ts";
import type { Insights } from "./ai/insights.ts";
import { todayIST } from "./dates.ts";
import { tenantOf } from "./invoice-state.ts";
import type { ActionResult } from "./invoice-workflow.ts";
import type { Client, Invoice, Profile } from "./types.ts";

export interface BriefLoadData {
  ins: Insights;
  invoices: Invoice[];
  clients: Client[];
}

export interface BriefGetDeps {
  load: (userId: string) => Promise<BriefLoadData>;
  getBrief: (opts: { userId: string; tenant: string; ins: Insights; invoices: Invoice[]; clients: Client[]; generate: boolean }) => Promise<Brief>;
}

export async function handleBriefGet(owner: Profile, deps: BriefGetDeps): Promise<ActionResult<Brief>> {
  const d = await deps.load(owner.id);
  return {
    ok: true,
    status: 200,
    body: await deps.getBrief({ userId: owner.id, tenant: tenantOf(owner.id), ...d, generate: false }),
  };
}

export interface BriefPostDeps extends BriefGetDeps {
  rateLimit: (key: string, limit: number, windowMs: number) => boolean;
  ensureTenant: (owner: Profile) => Promise<unknown>;
}

export async function handleBriefPost(owner: Profile, ip: string, deps: BriefPostDeps): Promise<ActionResult<Brief>> {
  if (!deps.rateLimit(`brief:${owner.id}`, 6, 60 * 60_000) || !deps.rateLimit(`brief-ip:${ip}`, 12, 60 * 60_000)) {
    return { ok: false, status: 429, error: "Please try again in a little while." };
  }
  await deps.ensureTenant(owner);
  const d = await deps.load(owner.id);
  try {
    return {
      ok: true,
      status: 200,
      body: await deps.getBrief({ userId: owner.id, tenant: tenantOf(owner.id), ...d, generate: true }),
    };
  } catch {
    return { ok: false, status: 503, error: "The summary can't be written right now. The numbers below are still current." };
  }
}

export function createBriefStoreRunner(deps: BriefStoreDeps) {
  return (opts: { userId: string; tenant: string; ins: Insights; invoices: Invoice[]; clients: Client[]; generate: boolean }) =>
    resolveBrief(opts, deps);
}

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

export interface AiExtractDeps {
  rateLimit: (key: string, limit: number, windowMs: number) => boolean;
  ensureTenant: (owner: Profile) => Promise<unknown>;
  extract: (tenant: string, text: string, image: { mime: string; data: string } | null, ip: string) => Promise<Extraction>;
  listClients: (userId: string) => Promise<DraftClient[]>;
  today?: string;
}

export async function handleAiExtract(
  owner: Profile,
  body: Record<string, unknown>,
  ip: string,
  deps: AiExtractDeps,
): Promise<ActionResult<{ draft: Draft; transcript: string }>> {
  if (!deps.rateLimit(`extract:${owner.id}`, 20, 60 * 60_000) || !deps.rateLimit(`extract-ip:${ip}`, 30, 60 * 60_000)) {
    return {
      ok: false,
      status: 429,
      error: "That's a lot of drafts for one hour. Please try again later, or fill the form by hand.",
    };
  }

  const text = typeof body.text === "string" ? body.text.slice(0, 1500) : "";
  const img = body.image as { mime?: unknown; data?: unknown } | undefined;
  const image =
    img && typeof img.data === "string" && IMAGE_TYPES.includes(String(img.mime))
      ? { mime: String(img.mime), data: img.data.replace(/^data:[^,]+,/, "") }
      : null;
  if (image && image.data.length > 5_600_000) {
    return { ok: false, status: 400, error: "That photo is too large. Please use one under 4 MB." };
  }
  if (!text.trim() && !image) {
    return { ok: false, status: 400, error: "Type a message or add a photo first." };
  }

  await deps.ensureTenant(owner);
  try {
    const x = await deps.extract(tenantOf(owner.id), text, image, ip);
    if (x.refused) {
      return {
        ok: false,
        status: 422,
        error: "That message can't be turned into an invoice. Describe the work and the amounts.",
      };
    }
    if (x.flags.includes("model_unavailable") || x.flags.includes("unusable_output")) {
      return {
        ok: false,
        status: 503,
        error: "The drafting assistant is busy right now. Try again in a minute, or fill the form by hand.",
      };
    }
    const clients = await deps.listClients(owner.id);
    const draft = buildDraft(x, clients, deps.today ?? todayIST(), owner.default_due_days || 15);
    return { ok: true, status: 200, body: { draft, transcript: x.transcript } };
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 429) return { ok: false, status: 429, error: "Too many requests. Please wait a few minutes." };
    if (err instanceof AIUnavailable || status === 503) {
      return {
        ok: false,
        status: 503,
        error: "Drafting from a message is unavailable right now. You can still fill the form by hand.",
      };
    }
    if (status === 400) return { ok: false, status: 400, error: (err as Error).message };
    throw err;
  }
}
