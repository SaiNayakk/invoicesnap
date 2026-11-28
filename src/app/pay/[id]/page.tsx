"use client";

import { use, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Loader2 } from "lucide-react";
import { demoStep } from "@/components/demo/demo-events";
import { PayInvoiceView, type PayInvoiceData } from "@/components/pay/pay-invoice-view";

/** The page a client opens from WhatsApp: what they owe, a UPI QR and deep link, and "I've paid". */
export default function PayPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const inDemoPhone = useSearchParams().get("demo") === "phone";
  const [data, setData] = useState<PayInvoiceData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claiming, setClaiming] = useState(false);

  useEffect(() => {
    let live = true;
    fetch(`/api/pay/${id}`)
      .then(async (r) => ({ ok: r.ok, d: await r.json().catch(() => ({})) }))
      .then(({ ok, d }) => {
        if (!live) return;
        if (!ok || d.error) setError(d.error ?? "Couldn't load this invoice.");
        else setData(d);
      })
      .catch(() => live && setError("Couldn't load this invoice."));
    return () => {
      live = false;
    };
  }, [id]);

  async function claim() {
    setClaiming(true);
    setClaimError(null);
    try {
      const res = await fetch(`/api/pay/${id}/claimed`, { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setClaimError(d.error ?? "Something went wrong. Please try again.");
        return;
      }
      setData((x) => (x ? { ...x, status: "payment_pending" } : x));
      demoStep("pay");
    } catch {
      setClaimError("Couldn't reach the server. Please try again.");
    } finally {
      setClaiming(false);
    }
  }

  const back = inDemoPhone ? (
    <button onClick={() => router.push("/demo/phone")} className="mb-4 flex items-center gap-1.5 text-sm text-zinc-400 hover:text-zinc-200">
      <ArrowLeft size={15} /> Back to chat
    </button>
  ) : null;

  if (error || !data) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-950 p-6 text-center">
        {back}
        {error ? <p className="text-sm text-zinc-400">{error}</p> : <Loader2 className="animate-spin text-zinc-600" size={22} />}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-zinc-950 px-4 py-6">
      <PayInvoiceView
        data={data}
        claiming={claiming}
        claimError={claimError}
        onClaim={claim}
        backSlot={back}
      />
    </div>
  );
}
