"use client";

import { useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Check, CheckCircle2, Copy, Loader2, Smartphone } from "lucide-react";
import { copyToClipboard } from "@/lib/clipboard";
import { formatDay } from "@/lib/dates";
import { formatCurrency } from "@/lib/utils";

export interface PayInvoiceItem {
  description: string;
  quantity: number;
  rate: number;
  amount: number;
}

export interface PayInvoiceData {
  invoice_number: string;
  invoice_date: string;
  due_date: string;
  status: string;
  subtotal: number;
  gst_amount: number;
  gst_rate: number;
  total: number;
  business_name: string;
  business_city: string;
  upi_id: string | null;
  client_name: string;
  items: PayInvoiceItem[];
}

export function PayInvoiceView({
  data,
  preview = false,
  claiming = false,
  claimError = null,
  onClaim,
  backSlot,
}: {
  data: PayInvoiceData;
  preview?: boolean;
  claiming?: boolean;
  claimError?: string | null;
  onClaim?: () => void;
  backSlot?: React.ReactNode;
}) {
  const [copiedUpi, setCopiedUpi] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  async function copyUpi() {
    if (!data.upi_id) return;
    const ok = await copyToClipboard(data.upi_id);
    if (!ok) return;
    setCopiedUpi(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopiedUpi(false), 1800);
  }

  const upi = data.upi_id
    ? `upi://pay?pa=${encodeURIComponent(data.upi_id)}&pn=${encodeURIComponent(data.business_name)}&am=${data.total.toFixed(2)}&cu=INR&tn=${encodeURIComponent(data.invoice_number)}`
    : null;
  const late = data.status === "overdue";
  const formattedDue = data.due_date ? formatDay(data.due_date, true) : "—";

  return (
    <div className="mx-auto w-full max-w-sm space-y-4">
      {backSlot}
      <div className="text-center">
        <p className="text-xs text-zinc-500">Invoice from</p>
        {preview ? (
          <h2 className="mt-0.5 break-words text-lg font-semibold text-zinc-100">{data.business_name}</h2>
        ) : (
          <h1 className="mt-0.5 break-words text-lg font-semibold text-zinc-100">{data.business_name}</h1>
        )}
        <p className="break-words text-xs text-zinc-500">{data.invoice_number} · for {data.client_name}</p>
      </div>

      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5">
        <p className="text-center text-xs text-zinc-500">{data.status === "paid" ? "Paid" : "Amount due"}</p>
        <p className="mt-1 break-words text-center text-3xl font-semibold tracking-tight tabular-nums text-zinc-50 sm:text-4xl">
          {formatCurrency(data.total)}
        </p>
        <p className={`mt-1.5 text-center text-xs ${late ? "text-amber-300" : "text-zinc-500"}`}>
          {late ? "Was due" : "Due"} {formattedDue}
        </p>
        <ul className="mt-4 space-y-1.5 border-t border-zinc-800 pt-3 text-xs">
          {data.items.length === 0 ? (
            <li className="text-center text-zinc-500">No items added yet</li>
          ) : (
            data.items.map((it, i) => (
              <li key={i} className="flex justify-between gap-3">
                <span className="min-w-0 break-words text-zinc-400">
                  {it.description}
                  {it.quantity !== 1 && ` × ${it.quantity}`}
                </span>
                <span className="shrink-0 tabular-nums text-zinc-300">{formatCurrency(it.amount)}</span>
              </li>
            ))
          )}
          {data.gst_amount > 0 && (
            <li className="flex justify-between gap-3">
              <span className="text-zinc-400">GST {data.gst_rate}%</span>
              <span className="shrink-0 tabular-nums text-zinc-300">{formatCurrency(data.gst_amount)}</span>
            </li>
          )}
        </ul>
      </div>

      {data.status === "paid" ? (
        <div className="rounded-2xl border border-emerald-500/20 bg-emerald-500/10 p-5 text-center">
          <CheckCircle2 size={22} className="mx-auto text-emerald-400" />
          <p className="mt-2 text-sm font-medium text-emerald-200">Payment received. Thank you!</p>
        </div>
      ) : (
        <>
          {upi ? (
            <div className="flex flex-col items-center gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5">
              <p className="text-xs text-zinc-500">Scan with any UPI app</p>
              <div className="rounded-xl bg-white p-3">
                <QRCodeSVG value={upi} size={156} />
              </div>
              <button
                type="button"
                onClick={copyUpi}
                aria-label={`Copy UPI ID ${data.upi_id}`}
                className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-950 px-3 py-1 font-mono text-xs text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
              >
                <span className="truncate">{data.upi_id}</span>
                {copiedUpi ? (
                  <Check size={12} className="shrink-0 text-emerald-400" />
                ) : (
                  <Copy size={12} className="shrink-0 text-zinc-500" />
                )}
                <span role="status" aria-live="polite" className={copiedUpi ? "shrink-0 font-sans text-[11px] text-emerald-400" : "sr-only"}>
                  {copiedUpi ? "Copied" : ""}
                </span>
              </button>
              {preview ? (
                <span
                  aria-disabled="true"
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-zinc-700/70 text-sm text-zinc-400"
                >
                  <Smartphone size={15} /> Open a UPI app
                </span>
              ) : (
                <a
                  href={upi}
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-zinc-700 text-sm text-zinc-200 hover:bg-zinc-800"
                >
                  <Smartphone size={15} /> Open a UPI app
                </a>
              )}
            </div>
          ) : (
            <p className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 text-center text-sm text-zinc-400">
              Please contact {data.business_name} for payment details.
            </p>
          )}
          {data.status === "payment_pending" ? (
            <div className="rounded-2xl border border-emerald-500/20 bg-emerald-500/10 p-4 text-center">
              <p className="text-sm font-medium text-emerald-200">Thanks, we&apos;ve told {data.business_name}.</p>
              <p className="mt-0.5 text-xs text-zinc-400">They&apos;ll confirm once the payment shows up.</p>
            </div>
          ) : (
            <div className="space-y-2">
              {claimError && (
                <p role="alert" className="rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-center text-sm text-red-300">
                  {claimError}
                </p>
              )}
              <button
                type="button"
                onClick={preview ? undefined : onClaim}
                disabled={preview || claiming}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 text-sm font-semibold text-zinc-950 hover:bg-emerald-400 disabled:cursor-default disabled:opacity-60"
              >
                {claiming && <Loader2 size={15} className="animate-spin" />} I&apos;ve paid
              </button>
            </div>
          )}
        </>
      )}
      <p className="pb-4 text-center text-[11px] text-zinc-600">Sent with InvoiceSnap</p>
    </div>
  );
}
