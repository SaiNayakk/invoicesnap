"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { BarChart3, FileText, LayoutDashboard, Plus, Search, Settings, UserPlus, Users, X } from "lucide-react";
import { cn } from "@/lib/utils";

interface CommandItem {
  id: string;
  label: string;
  hint: string;
  keywords: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  run: () => void;
}

export const OPEN_PALETTE_EVENT = "invoicesnap:open-palette";
export const NEW_CLIENT_EVENT = "invoicesnap:new-client";

export function CommandPalette() {
  const [open, setOpen] = useState(false);

  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    const onOpenEvent = () => setOpen(true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(OPEN_PALETTE_EVENT, onOpenEvent);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(OPEN_PALETTE_EVENT, onOpenEvent);
    };
  }, []);

  if (!open) return null;
  return <CommandPaletteDialog onClose={close} />;
}

function CommandPaletteDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const pathname = usePathname();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const commands = useMemo<CommandItem[]>(
    () => [
      {
        id: "new-invoice",
        label: "New invoice",
        hint: "/invoices/new",
        keywords: "create invoice bill draft",
        icon: Plus,
        run: () => router.push("/invoices/new"),
      },
      {
        id: "new-client",
        label: "New client",
        hint: "Add client",
        keywords: "add customer contact gstin",
        icon: UserPlus,
        run: () => {
          if (pathname === "/clients") {
            window.dispatchEvent(new CustomEvent(NEW_CLIENT_EVENT));
          } else {
            router.push("/clients?new=1");
          }
        },
      },
      {
        id: "go-overview",
        label: "Go to Overview",
        hint: "/dashboard",
        keywords: "home dashboard overview",
        icon: LayoutDashboard,
        run: () => router.push("/dashboard"),
      },
      {
        id: "go-invoices",
        label: "Go to Invoices",
        hint: "/invoices",
        keywords: "invoices bills list",
        icon: FileText,
        run: () => router.push("/invoices"),
      },
      {
        id: "go-clients",
        label: "Go to Clients",
        hint: "/clients",
        keywords: "clients customers directory",
        icon: Users,
        run: () => router.push("/clients"),
      },
      {
        id: "go-reports",
        label: "Go to Reports",
        hint: "/analytics",
        keywords: "reports analytics gst gstr1 csv",
        icon: BarChart3,
        run: () => router.push("/analytics"),
      },
      {
        id: "go-settings",
        label: "Go to Settings",
        hint: "/settings",
        keywords: "settings profile upi gstin bank",
        icon: Settings,
        run: () => router.push("/settings"),
      },
    ],
    [pathname, router],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) => c.label.toLowerCase().includes(q) || c.keywords.includes(q) || c.hint.toLowerCase().includes(q),
    );
  }, [commands, query]);

  useEffect(() => {
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, []);

  const activeIndex = filtered.length === 0 ? -1 : Math.min(selected, filtered.length - 1);

  function execute(item: CommandItem) {
    onClose();
    item.run();
  }

  function onInputKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filtered.length > 0) setSelected((i) => (i + 1) % filtered.length);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filtered.length > 0) setSelected((i) => (i - 1 + filtered.length) % filtered.length);
      return;
    }
    if (e.key === "Enter" && activeIndex >= 0) {
      e.preventDefault();
      execute(filtered[activeIndex]);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 px-4 pt-16 sm:pt-24"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl shadow-black/80"
      >
        <div className="flex items-center gap-2 border-b border-zinc-800 px-3.5 py-2.5">
          <Search size={15} className="shrink-0 text-zinc-500" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelected(0);
            }}
            onKeyDown={onInputKeyDown}
            placeholder="Jump to a page or action…"
            aria-label="Search commands"
            className="h-8 min-w-0 flex-1 bg-transparent text-base text-zinc-100 placeholder:text-zinc-500 focus:outline-none sm:text-sm"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200"
          >
            <X size={15} />
          </button>
        </div>

        <ul role="listbox" aria-label="Commands" className="max-h-72 overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <li className="px-3 py-6 text-center text-xs text-zinc-500">No matching commands.</li>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const isSelected = idx === activeIndex;
              return (
                <li key={item.id} role="option" aria-selected={isSelected}>
                  <button
                    type="button"
                    onMouseEnter={() => setSelected(idx)}
                    onClick={() => execute(item)}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50",
                      isSelected ? "bg-zinc-800/90 text-zinc-50" : "text-zinc-300 hover:bg-zinc-900",
                    )}
                  >
                    <Icon size={15} className={isSelected ? "text-emerald-400" : "text-zinc-500"} />
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    <span className="shrink-0 text-[11px] text-zinc-500">{item.hint}</span>
                  </button>
                </li>
              );
            })
          )}
        </ul>

        <div className="flex items-center justify-between border-t border-zinc-800 px-3.5 py-2 text-[11px] text-zinc-500">
          <span>↑↓ navigate · ↵ open</span>
          <span>Esc close</span>
        </div>
      </div>
    </div>
  );
}
