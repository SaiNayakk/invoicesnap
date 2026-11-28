"use client";

import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { buildGstr1B2BRows, buildGstr1Csv, type Gstr1ClientInput, type Gstr1InvoiceInput } from "@/lib/gstr1";

function formatMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  if (!y || !m) return monthKey;
  return new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(y, m - 1, 1)),
  );
}

export function Gstr1Export({
  months,
  defaultMonth,
  invoices,
  clients,
}: {
  months: string[];
  defaultMonth: string;
  invoices: Gstr1InvoiceInput[];
  clients: Gstr1ClientInput[];
}) {
  const options = useMemo(() => {
    const set = new Set(months);
    if (defaultMonth) set.add(defaultMonth);
    return [...set].sort((a, b) => b.localeCompare(a));
  }, [months, defaultMonth]);

  const [month, setMonth] = useState(options[0] ?? defaultMonth);

  const b2bCount = useMemo(
    () => buildGstr1B2BRows({ month, invoices, clients }).length,
    [month, invoices, clients],
  );

  function downloadCsv() {
    const { csv } = buildGstr1Csv({ month, invoices, clients });
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `gstr1-b2b-${month}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="sr-only" htmlFor="gstr1-month">GSTR-1 export month</label>
      <select
        id="gstr1-month"
        value={month}
        onChange={(e) => setMonth(e.target.value)}
        className="h-8 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 text-xs text-zinc-200 focus:border-zinc-600 focus:outline-none"
      >
        {options.map((m) => (
          <option key={m} value={m}>
            {formatMonthLabel(m)}
          </option>
        ))}
      </select>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={downloadCsv}
        title={`${b2bCount} B2B invoice${b2bCount === 1 ? "" : "s"} in ${formatMonthLabel(month)}`}
      >
        <Download size={13} />
        <span>GSTR-1 CSV</span>
        <span className="text-zinc-500">({b2bCount})</span>
      </Button>
    </div>
  );
}
