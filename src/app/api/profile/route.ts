import { NextResponse, type NextRequest } from "next/server";
import { createPBAdminClient } from "@/lib/pb/server";
import { asOwner, body, fail } from "@/lib/api";
import { updateOwnerProfile } from "@/lib/profile-workflow";

/** Only whitelisted profile fields; plan, counter and email can't be set here. */
export async function PATCH(req: NextRequest) {
  return asOwner(async (owner) => {
    const pb = await createPBAdminClient();
    const result = await updateOwnerProfile(owner, await body(req), {
      updateUser: (userId, patch) => pb.collection("users").update(userId, patch),
    });
    return result.ok ? NextResponse.json(result.body, { status: result.status }) : fail(result.error, result.status);
  });
}
