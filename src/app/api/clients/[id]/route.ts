import { NextResponse, type NextRequest } from "next/server";
import { createPBAdminClient } from "@/lib/pb/server";
import { getClient } from "@/lib/data";
import { asOwner, body, fail } from "@/lib/api";
import { updateOwnerClient } from "@/lib/clients-workflow";
import { invalidateInsights } from "@/lib/ai/insights";
import type { Client } from "@/lib/types";

type Params = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Params) {
  return asOwner(async (owner) => {
    const pb = await createPBAdminClient();
    const result = await updateOwnerClient(owner, (await params).id, await body(req), {
      getClient,
      updateClient: (id, data) => pb.collection("clients").update(id, data) as unknown as Promise<Client>,
      invalidateInsights,
    });
    return result.ok ? NextResponse.json(result.body, { status: result.status }) : fail(result.error, result.status);
  });
}
