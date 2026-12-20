import { NextResponse, type NextRequest } from "next/server";
import { createPBAdminClient } from "@/lib/pb/server";
import { listClients } from "@/lib/data";
import { asOwner, body, fail } from "@/lib/api";
import { invalidateInsights } from "@/lib/ai/insights";
import { createOwnerClient, listOwnerClients } from "@/lib/clients-workflow";
import type { Client } from "@/lib/types";

export async function GET() {
  return asOwner(async (owner) => {
    const result = await listOwnerClients(owner, { listClients });
    return result.ok ? NextResponse.json(result.body, { status: result.status }) : fail(result.error, result.status);
  });
}

export async function POST(req: NextRequest) {
  return asOwner(async (owner) => {
    const pb = await createPBAdminClient();
    const result = await createOwnerClient(owner, await body(req), {
      createClient: (data) => pb.collection("clients").create(data) as unknown as Promise<Client>,
      invalidateInsights,
    });
    return result.ok ? NextResponse.json(result.body, { status: result.status }) : fail(result.error, result.status);
  });
}
