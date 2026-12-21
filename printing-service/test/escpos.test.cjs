"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { buildEscPosReceipt, parseLogoRaster } = require("../src/escpos.cjs");

const receipt = {
  sale: {
    id: 7,
    receiptNumber: "SP-TEST-1",
    subtotal: "120.00",
    discount: "0.00",
    tax: "0.00",
    total: "120.00",
    createdAt: "2026-01-01T10:00:00.000Z",
    cashier: "Amina",
    customer: "Walk-in",
    cashReceived: "150.00",
    changeDue: "30.00",
  },
  business: { name: "Smart POS Shop", phone: "0700000000", address: "Nairobi", logoUrl: null },
  items: [{
    id: 1,
    sku: "TEST-1",
    name: "Tea leaves",
    quantity: "2",
    unitPrice: "60.00",
    lineTotal: "120.00",
  }],
  payments: [{ method: "mpesa", amount: "120.00", status: "completed", reference: "QWE1234567" }],
};

test("ESC/POS receipts preserve transaction details, references, and cutter command", () => {
  const output = buildEscPosReceipt(receipt, 80);
  const text = output.toString("ascii");
  assert.match(text, /Smart POS Shop/);
  assert.match(text, /SP-TEST-1/);
  assert.match(text, /Amina/);
  assert.match(text, /Tea leaves/);
  assert.match(text, /GRAND TOTAL/);
  assert.match(text, /KES 120\.00/);
  assert.match(text, /QWE1234567/);
  assert.deepEqual([...output.subarray(-3)], [0x1d, 0x56, 0x00]);
});

test("ESC/POS formatter supports 58mm and 80mm and rejects invalid receipt values", () => {
  assert.ok(buildEscPosReceipt(receipt, 58).length > 0);
  assert.ok(buildEscPosReceipt(receipt, 80).length > 0);
  assert.throws(() => buildEscPosReceipt(receipt, 72), /58mm or 80mm/);
  assert.throws(() => buildEscPosReceipt({
    ...receipt,
    sale: { ...receipt.sale, total: "invalid" },
  }, 80), /invalid amount/);
});

test("optional monochrome receipt logo is validated and included in ESC/POS raster output", () => {
  const logoRaster = { width: 8, height: 2, data: Buffer.from([0xff, 0x00]).toString("base64") };
  assert.deepEqual(parseLogoRaster(logoRaster, 80), {
    width: 8,
    height: 2,
    bitmap: Buffer.from([0xff, 0x00]),
  });
  const output = buildEscPosReceipt(receipt, 80, { logoRaster });
  assert.ok(output.includes(Buffer.from([0x1d, 0x76, 0x30, 0x00])));
  assert.throws(() => parseLogoRaster({ width: 577, height: 1, data: "AAAA" }, 80), /supported thermal print size/);
});
