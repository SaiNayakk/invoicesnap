import { NextResponse, type NextRequest } from "next/server";
import { createPBAdminClient } from "@/lib/pb/server";
import { getInvoice, setStatus } from "@/lib/data";
import { asOwner, body, fail } from "@/lib/api";
import { invalidateInsights } from "@/lib/ai/insights";
import { deleteOwnerInvoice, getOwnerInvoice, patchOwnerInvoice } from "@/lib/invoice-workflow";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  return asOwner(async (owner) => {
    const result = await getOwnerInvoice(owner, (await params).id, { getInvoice });
    return result.ok ? NextResponse.json(result.body, { status: result.status }) : fail(result.error, result.status);
  });
}

/** Only a few transitions are allowed; nothing else about an invoice is editable after it's sent. */
export async function PATCH(req: NextRequest, { params }: Params) {
  return asOwner(async (owner) => {
    const result = await patchOwnerInvoice(owner, (await params).id, await body(req), { getInvoice, setStatus });
    return result.ok ? NextResponse.json(result.body, { status: result.status }) : fail(result.error, result.status);
  });
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  return asOwner(async (owner) => {
    const pb = await createPBAdminClient();
    const result = await deleteOwnerInvoice(owner, (await params).id, {
      getInvoice,
      deleteInvoice: (id) => pb.collection("invoices").delete(id),
      invalidateInsights,
    });
    return result.ok ? NextResponse.json(result.body, { status: result.status }) : fail(result.error, result.status);
  });
}
