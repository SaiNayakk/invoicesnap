import { NextResponse } from "next/server";
import { createPBAdminClient } from "@/lib/pb/server";
import { asOwner, fail } from "@/lib/api";
import { handleDemoPhone, type DemoPhoneClientRow, type DemoPhoneMessageRow } from "@/lib/demo/handlers";

/** Demo only: the sandbox's WhatsApp traffic, grouped into chats for the phone view. */
export async function GET() {
  return asOwner(async (owner) => {
    const result = await handleDemoPhone(owner, {
      loadPhoneData: async (userId, since) => {
        const pb = await createPBAdminClient();
        const [messages, clients] = await Promise.all([
          pb.collection("invoice_messages").getFullList({
            filter: pb.filter("user = {:u} && at >= {:s}", { u: userId, s: since }),
            fields: "id,client,invoice,kind,body,at,ai_written",
          }),
          pb.collection("clients").getFullList({
            filter: pb.filter("user = {:u}", { u: userId }),
            fields: "id,name,phone",
          }),
        ]);
        return {
          messages: messages as unknown as DemoPhoneMessageRow[],
          clients: clients as unknown as DemoPhoneClientRow[],
        };
      },
    });
    return result.ok ? NextResponse.json(result.body, { status: result.status }) : fail(result.error, result.status);
  });
}
