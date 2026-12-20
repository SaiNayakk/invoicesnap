import { NextResponse, type NextRequest } from "next/server";
import { renderToBuffer } from "@react-pdf/renderer";
import { getInvoice } from "@/lib/data";
import { asOwner, fail } from "@/lib/api";
import { handleInvoicePdf } from "@/lib/pdf-handlers";
import { InvoicePDF } from "@/components/pdf/invoice-pdf";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  return asOwner(async (owner) => {
    const result = await handleInvoicePdf(owner, (await params).id, {
      getInvoice,
      renderPdf: async (pdfData) =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        renderToBuffer(InvoicePDF({ invoice: pdfData as any }) as any),
    });
    if (!result.ok) return fail(result.error, result.status);
    return new NextResponse(result.body.pdf as unknown as BodyInit, {
      headers: result.body.headers,
    });
  });
}
