import type { Metadata } from "next";
import { requireOwner } from "@/lib/owner";
import { isDemoUser, listClients } from "@/lib/data";
import { todayIST } from "@/lib/dates";
import { InvoiceBuilder } from "./builder";

export const metadata: Metadata = { title: "New invoice" };

export default async function NewInvoicePage() {
  const owner = await requireOwner();
  const clients = await listClients(owner.id);
  const nextNumber = `${owner.invoice_prefix || "INV"}-${new Date().getFullYear()}-${String((Number(owner.invoice_counter) || 0) + 1).padStart(3, "0")}`;
  return (
    <InvoiceBuilder
      clients={clients.map((c) => ({ id: c.id, name: c.name, phone: c.phone, gst_number: c.gst_number, state: c.state }))}
      seller={{
        business_name: owner.business_name || "Your business",
        city: owner.city || "",
        upi_id: owner.upi_id || "",
        gst_number: owner.gst_number,
        state: owner.state,
        hasUpi: Boolean(owner.upi_id),
        nextNumber,
      }}
      today={todayIST()}
      defaultDueDays={owner.default_due_days || 15}
      demo={isDemoUser(owner)}
    />
  );
}
