import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildGstr1B2BRows,
  buildGstr1Csv,
  escapeCsvCell,
  formatGstr1Date,
  formatInrCsv,
  resolvePlaceOfSupply,
} from "../src/lib/gstr1.ts";
import { fakeGstin } from "../src/lib/demo/simulate.ts";

test("escapeCsvCell handles commas, quotes, newlines, and nullish values", () => {
  assert.equal(escapeCsvCell("plain"), "plain");
  assert.equal(escapeCsvCell(18), "18");
  assert.equal(escapeCsvCell(null), "");
  assert.equal(escapeCsvCell(undefined), "");
  assert.equal(escapeCsvCell("Bengaluru, Karnataka"), '"Bengaluru, Karnataka"');
  assert.equal(escapeCsvCell('Acme "Studio" LLP'), '"Acme ""Studio"" LLP"');
  assert.equal(escapeCsvCell("line1\nline2"), '"line1\nline2"');
  assert.equal(escapeCsvCell("line1\r\nline2"), '"line1\r\nline2"');
});

test("formatInrCsv formats INR amounts with 2 decimals and avoids negative zero", () => {
  assert.equal(formatInrCsv(0), "0.00");
  assert.equal(formatInrCsv(-0.001), "0.00");
  assert.equal(formatInrCsv(1234.5), "1234.50");
  assert.equal(formatInrCsv(999999999), "999999999.00");
  assert.equal(formatInrCsv(Number.NaN), "0.00");
});

test("formatGstr1Date converts YYYY-MM-DD to DD-MM-YYYY", () => {
  assert.equal(formatGstr1Date("2026-09-28"), "28-09-2026");
  assert.equal(formatGstr1Date("invalid"), "invalid");
});

test("resolvePlaceOfSupply formats code-state from GSTIN or fallback state", () => {
  const kaGstin = fakeGstin("29", "AABCB7710Q");
  assert.equal(resolvePlaceOfSupply(kaGstin, ""), "29-Karnataka");
  assert.equal(resolvePlaceOfSupply("", "Maharashtra"), "27-Maharashtra");
  assert.equal(resolvePlaceOfSupply("", "Unknown Territory"), "Unknown Territory");
});

test("buildGstr1Csv filters chosen month, excludes drafts/cancelled/B2C, and formats B2B rows", () => {
  const kaGstin = fakeGstin("29", "AABCB7710Q");
  const tnGstin = fakeGstin("33", "AADCG9913R");
  const clients = [
    { id: "c1", name: "Brewline, Coffee", gst_number: kaGstin, state: "Karnataka" },
    { id: "c2", name: "Greenleaf", gst_number: tnGstin, state: "Tamil Nadu" },
    { id: "c3", name: "Sneha Retail", gst_number: "", state: "Karnataka" },
  ];
  const invoices = [
    {
      invoice_number: "NLS-2026-002",
      invoice_date: "2026-09-15",
      status: "paid" as const,
      subtotal: 10000,
      gst_rate: 18,
      cgst_amount: 900,
      sgst_amount: 900,
      igst_amount: 0,
      total: 11800,
      supply_type: "intra" as const,
      client: "c1",
    },
    {
      invoice_number: "NLS-2026-003",
      invoice_date: "2026-09-18",
      status: "sent" as const,
      subtotal: 50000,
      gst_rate: 18,
      cgst_amount: 0,
      sgst_amount: 0,
      igst_amount: 9000,
      total: 59000,
      supply_type: "inter" as const,
      client: "c2",
    },
    {
      invoice_number: "NLS-2026-004",
      invoice_date: "2026-09-20",
      status: "sent" as const,
      subtotal: 4000,
      gst_rate: 18,
      cgst_amount: 360,
      sgst_amount: 360,
      igst_amount: 0,
      total: 4720,
      supply_type: "intra" as const,
      client: "c3", // B2C: no GSTIN
    },
    {
      invoice_number: "NLS-2026-005",
      invoice_date: "2026-09-22",
      status: "draft" as const,
      subtotal: 2000,
      gst_rate: 18,
      cgst_amount: 180,
      sgst_amount: 180,
      igst_amount: 0,
      total: 2360,
      supply_type: "intra" as const,
      client: "c1",
    },
    {
      invoice_number: "NLS-2026-006",
      invoice_date: "2026-09-23",
      status: "cancelled" as const,
      subtotal: 2000,
      gst_rate: 18,
      cgst_amount: 180,
      sgst_amount: 180,
      igst_amount: 0,
      total: 2360,
      supply_type: "intra" as const,
      client: "c1",
    },
    {
      invoice_number: "NLS-2026-001",
      invoice_date: "2026-08-30",
      status: "paid" as const,
      subtotal: 1000,
      gst_rate: 18,
      cgst_amount: 90,
      sgst_amount: 90,
      igst_amount: 0,
      total: 1180,
      supply_type: "intra" as const,
      client: "c1",
    },
  ];

  const rows = buildGstr1B2BRows({ month: "2026-09", invoices, clients });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    gstin: kaGstin,
    invoiceNumber: "NLS-2026-002",
    invoiceDate: "15-09-2026",
    invoiceValue: "11800.00",
    placeOfSupply: "29-Karnataka",
    rate: "18",
    taxableValue: "10000.00",
    igst: "0.00",
    cgst: "900.00",
    sgst: "900.00",
  });
  assert.deepEqual(rows[1], {
    gstin: tnGstin,
    invoiceNumber: "NLS-2026-003",
    invoiceDate: "18-09-2026",
    invoiceValue: "59000.00",
    placeOfSupply: "33-Tamil Nadu",
    rate: "18",
    taxableValue: "50000.00",
    igst: "9000.00",
    cgst: "0.00",
    sgst: "0.00",
  });

  const { csv, rowCount } = buildGstr1Csv({ month: "2026-09", invoices, clients });
  assert.equal(rowCount, 2);
  const lines = csv.split("\n");
  assert.equal(lines.length, 3);
  assert.equal(
    lines[0],
    "GSTIN/UIN of Recipient,Invoice Number,Invoice Date,Invoice Value,Place Of Supply,Rate,Taxable Value,IGST Amount,CGST Amount,SGST Amount",
  );
  assert.equal(
    lines[1],
    `${kaGstin},NLS-2026-002,15-09-2026,11800.00,29-Karnataka,18,10000.00,0.00,900.00,900.00`,
  );
  assert.equal(
    lines[2],
    `${tnGstin},NLS-2026-003,18-09-2026,59000.00,33-Tamil Nadu,18,50000.00,9000.00,0.00,0.00`,
  );
});

test("buildGstr1Csv escapes special characters in invoice numbers and returns header-only when month is empty", () => {
  const kaGstin = fakeGstin("29", "AABCB7710Q");
  const { csv, rowCount } = buildGstr1Csv({
    month: "2026-10",
    invoices: [
      {
        invoice_number: 'INV, "SPECIAL"',
        invoice_date: "2026-10-05",
        status: "overdue",
        subtotal: 999999999,
        gst_rate: 18,
        cgst_amount: 89999999.91,
        sgst_amount: 89999999.91,
        igst_amount: 0,
        total: 1179999998.82,
        supply_type: "intra",
        client: "c1",
      },
    ],
    clients: [{ id: "c1", gst_number: kaGstin, state: "Karnataka" }],
  });
  assert.equal(rowCount, 1);
  assert.ok(csv.includes('"INV, ""SPECIAL"""'));
  assert.ok(csv.includes("999999999.00"));

  const empty = buildGstr1Csv({ month: "2026-11", invoices: [], clients: [] });
  assert.equal(empty.rowCount, 0);
  assert.equal(empty.csv.split("\n").length, 1);
});
