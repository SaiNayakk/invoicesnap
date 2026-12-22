import { validateGstin } from "./gst.ts";
import { isValidRecordId } from "./invoice-state.ts";
import type { ActionResult } from "./invoice-workflow.ts";
import type { Client, Profile } from "./types.ts";
import { cleanClient, InputError, type CleanedClient } from "./validation.ts";

export interface CreateClientRecord extends CleanedClient {
  user: string;
  source: "manual";
}

export async function resolveOwnedClient(
  userId: string,
  id: string,
  getClientById: (id: string) => Promise<Client>,
): Promise<Client | null> {
  if (!isValidRecordId(id)) return null;
  try {
    const client = await getClientById(id);
    return client.user === userId ? client : null;
  } catch {
    return null;
  }
}

function parseAndValidateClient(body: Record<string, unknown>): ActionResult<CleanedClient> {
  let cleaned: CleanedClient;
  try {
    cleaned = cleanClient(body);
  } catch (err) {
    if (err instanceof InputError) {
      return { ok: false, status: 400, error: err.message };
    }
    throw err;
  }
  if (cleaned.gst_number) {
    const gst = validateGstin(cleaned.gst_number);
    if (!gst.ok) return { ok: false, status: 400, error: `GSTIN: ${gst.error}` };
    cleaned.state ||= gst.state;
  }
  return { ok: true, status: 200, body: cleaned };
}

export async function listOwnerClients(
  owner: Profile,
  deps: { listClients: (userId: string) => Promise<Client[]> },
): Promise<ActionResult<{ clients: Client[] }>> {
  return { ok: true, status: 200, body: { clients: await deps.listClients(owner.id) } };
}

export interface CreateClientDeps {
  createClient: (data: CreateClientRecord) => Promise<Client>;
  invalidateInsights: (userId: string) => void;
}

export async function createOwnerClient(
  owner: Profile,
  body: Record<string, unknown>,
  deps: CreateClientDeps,
): Promise<ActionResult<{ client: Client }>> {
  const parsed = parseAndValidateClient(body);
  if (!parsed.ok) return parsed;
  const client = await deps.createClient({ ...parsed.body, user: owner.id, source: "manual" });
  deps.invalidateInsights(owner.id);
  return { ok: true, status: 201, body: { client } };
}

export interface UpdateClientDeps {
  getClient: (userId: string, id: string) => Promise<Client | null>;
  updateClient: (id: string, data: CleanedClient) => Promise<Client>;
  invalidateInsights: (userId: string) => void;
}

export async function updateOwnerClient(
  owner: Profile,
  id: string,
  body: Record<string, unknown>,
  deps: UpdateClientDeps,
): Promise<ActionResult<{ client: Client }>> {
  const existing = await deps.getClient(owner.id, id);
  if (!existing) return { ok: false, status: 404, error: "Not found" };
  const parsed = parseAndValidateClient(body);
  if (!parsed.ok) return parsed;
  const client = await deps.updateClient(existing.id, parsed.body);
  // Insights cache client details (e.g. GSTIN), so an edit must refresh them.
  deps.invalidateInsights(owner.id);
  return { ok: true, status: 200, body: { client } };
}
