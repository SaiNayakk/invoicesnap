import { test } from "node:test";
import assert from "node:assert/strict";
import { computeTotals, GST_SLABS } from "../src/lib/gst.ts";
import { clientIp, rateLimit } from "../src/lib/rate-limit.ts";
import { formatCurrency } from "../src/lib/utils.ts";

test("formatCurrency formats INR amounts including 0, paise, rounding, and large Indian groupings", () => {
  assert.equal(formatCurrency(0), "₹0");
  assert.equal(formatCurrency(5), "₹5");
  assert.equal(formatCurrency(1000), "₹1,000");
  assert.equal(formatCurrency(100000), "₹1,00,000");
  assert.equal(formatCurrency(12345678.9), "₹1,23,45,678.9");
  assert.equal(formatCurrency(0.05), "₹0.05");
  assert.equal(formatCurrency(100.5), "₹100.5");
  assert.equal(formatCurrency(100.0), "₹100");
  assert.equal(formatCurrency(100.125), "₹100.13");
  assert.equal(formatCurrency(100.999), "₹101");
  assert.equal(formatCurrency(-42.5), "-₹42.5");
});

test("computeTotals handles 0 values, paise rounding, large totals, and GST splits", () => {
  assert.deepEqual(computeTotals([], 18, "intra"), {
    subtotal: 0,
    gst_amount: 0,
    cgst_amount: 0,
    sgst_amount: 0,
    igst_amount: 0,
    total: 0,
  });

  assert.deepEqual(computeTotals([{ description: "Free", quantity: 5, rate: 0 }], 18, "inter"), {
    subtotal: 0,
    gst_amount: 0,
    cgst_amount: 0,
    sgst_amount: 0,
    igst_amount: 0,
    total: 0,
  });

  // Per-line rounding and odd-paise intra-state split: 1.5 * 10.01 = 15.015 -> 15.02; 5% = 0.751 -> 0.75
  const oddPaise = computeTotals([{ description: "Item", quantity: 1.5, rate: 10.01 }], 5, "intra");
  assert.equal(oddPaise.subtotal, 15.02);
  assert.equal(oddPaise.gst_amount, 0.75);
  assert.equal(oddPaise.cgst_amount, 0.38);
  assert.equal(oddPaise.sgst_amount, 0.37);
  assert.equal(oddPaise.cgst_amount + oddPaise.sgst_amount, oddPaise.gst_amount);
  assert.equal(oddPaise.igst_amount, 0);
  assert.equal(oddPaise.total, 15.77);

  // Large values (max qty * max rate allowed by cleanInvoice: 100_000 * 10_000_000 = 1e12)
  const large = computeTotals([{ description: "Enterprise", quantity: 100_000, rate: 10_000_000 }], 28, "inter");
  assert.equal(large.subtotal, 1_000_000_000_000);
  assert.equal(large.gst_amount, 280_000_000_000);
  assert.equal(large.igst_amount, 280_000_000_000);
  assert.equal(large.cgst_amount, 0);
  assert.equal(large.sgst_amount, 0);
  assert.equal(large.total, 1_280_000_000_000);

  for (const slab of GST_SLABS) {
    const intra = computeTotals([{ description: "Work", quantity: 1, rate: 101 }], slab, "intra");
    assert.equal(intra.cgst_amount + intra.sgst_amount, intra.gst_amount);
    assert.equal(intra.total, Math.round((intra.subtotal + intra.gst_amount) * 100) / 100);
  }
});

test("rateLimit enforces per-key quotas, resets after windowMs, and prunes expired buckets", (t) => {
  let now = 1_000_000;
  t.mock.method(Date, "now", () => now);

  assert.equal(rateLimit("test:alpha", 2, 1000), true);
  assert.equal(rateLimit("test:alpha", 2, 1000), true);
  assert.equal(rateLimit("test:alpha", 2, 1000), false);

  // Separate key has its own bucket
  assert.equal(rateLimit("test:beta", 1, 1000), true);
  assert.equal(rateLimit("test:beta", 1, 1000), false);

  // Before window expires, still blocked; at/after resetAt, allowed again
  now += 999;
  assert.equal(rateLimit("test:alpha", 2, 1000), false);
  now += 1;
  assert.equal(rateLimit("test:alpha", 2, 1000), true);

  // Trigger >10,000 bucket pruning path after advancing past previous expirations
  for (let i = 0; i < 10_005; i++) {
    rateLimit(`prune-seed:${i}`, 1, 500);
  }
  now += 600;
  assert.equal(rateLimit("prune-trigger", 1, 500), true);
});

test("clientIp prefers cf-connecting-ip, parses x-forwarded-for, and falls back to local", () => {
  const reqLike = (headers: Record<string, string>) =>
    ({ headers: new Headers(headers) }) as unknown as Parameters<typeof clientIp>[0];

  assert.equal(
    clientIp(reqLike({ "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "198.51.100.1, 10.0.0.1" })),
    "203.0.113.9",
  );
  assert.equal(clientIp(reqLike({ "x-forwarded-for": " 198.51.100.2 , 10.0.0.2 " })), "198.51.100.2");
  assert.equal(clientIp(reqLike({})), "local");
});
