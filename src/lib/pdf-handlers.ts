import type { ActionResult, OwnedInvoiceRecord } from "./invoice-workflow.ts";
import type { Profile } from "./types.ts";

export interface PdfProfileData {
  business_name: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
  gst_number: string;
  pan_number: string;
  upi_id: string;
  bank_name: string;
  bank_account_number: string;
  bank_ifsc: string;
}

export type PdfInvoiceData = Omit<OwnedInvoiceRecord["invoice"], "client"> & {
  items: OwnedInvoiceRecord["items"];
  client: OwnedInvoiceRecord["client"];
  profile: PdfProfileData;
};

export function buildInvoicePdfData(owner: Profile, found: OwnedInvoiceRecord): PdfInvoiceData {
  const { invoice, items, client } = found;
  return {
    ...invoice,
    items,
    client,
    profile: {
      business_name: owner.business_name || "Your Business",
      email: owner.email,
      phone: owner.phone,
      address: owner.address,
      city: owner.city,
      state: owner.state,
      pincode: owner.pincode,
      gst_number: owner.gst_number,
      pan_number: owner.pan_number,
      upi_id: owner.upi_id,
      bank_name: owner.bank_name,
      bank_account_number: owner.bank_account_number,
      bank_ifsc: owner.bank_ifsc,
    },
  };
}

export function pdfFilename(invoiceNumber: string): string {
  return `${invoiceNumber.replace(/[^\w-]/g, "")}.pdf`;
}

export interface InvoicePdfDeps {
  getInvoice: (userId: string, id: string) => Promise<OwnedInvoiceRecord | null>;
  renderPdf: (data: PdfInvoiceData) => Promise<Uint8Array>;
}

export async function handleInvoicePdf(
  owner: Profile,
  id: string,
  deps: InvoicePdfDeps,
): Promise<ActionResult<{ pdf: Uint8Array; headers: Record<string, string> }>> {
  const found = await deps.getInvoice(owner.id, id);
  if (!found) return { ok: false, status: 404, error: "Not found" };
  const pdfData = buildInvoicePdfData(owner, found);
  const pdf = await deps.renderPdf(pdfData);
  return {
    ok: true,
    status: 200,
    body: {
      pdf,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${pdfFilename(found.invoice.invoice_number)}"`,
        "Cache-Control": "no-store",
      },
    },
  };
}
