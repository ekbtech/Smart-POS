"use strict";

const ESC = 0x1b;
const GS = 0x1d;
const THERMAL_PRINTER = /thermal|receipt|pos|80\s?mm|xprinter|xp[-\s]?\d+|bixolon|epson\s?tm|star\s?tsp|citizen\s?ct|esc\/?pos/i;
const MAX_LOGO_BYTES = 192 * 1024;
const MAX_LOGO_HEIGHT = 2_000;

function printableText(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^\x20-\x7e]/g, "?");
}

function wrapText(value, width) {
  const words = printableText(value).trim().split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const word of words) {
    if (word.length > width) {
      if (line) lines.push(line);
      line = "";
      for (let offset = 0; offset < word.length; offset += width) {
        const segment = word.slice(offset, offset + width);
        if (segment.length === width) lines.push(segment);
        else line = segment;
      }
      continue;
    }
    if (line && line.length + word.length + 1 > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

function money(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) throw new Error("Receipt contains an invalid amount.");
  return `KES ${amount.toFixed(2)}`;
}

function fitColumns(left, right, width) {
  const rightText = printableText(right);
  const leftWidth = Math.max(1, width - rightText.length - 1);
  const leftLines = wrapText(left, leftWidth);
  const first = `${leftLines.shift().padEnd(leftWidth)} ${rightText}`;
  return [first, ...leftLines];
}

function parseLogoRaster(logoRaster, paperWidthMm) {
  if (logoRaster === undefined || logoRaster === null) return undefined;
  if (!logoRaster || typeof logoRaster !== "object"
    || !Number.isInteger(logoRaster.width) || logoRaster.width < 1
    || !Number.isInteger(logoRaster.height) || logoRaster.height < 1
    || logoRaster.height > MAX_LOGO_HEIGHT
    || typeof logoRaster.data !== "string"
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(logoRaster.data)) {
    throw new Error("The receipt logo image data is invalid.");
  }
  const maxWidth = paperWidthMm === 80 ? 576 : 384;
  const rowBytes = Math.ceil(logoRaster.width / 8);
  const bitmap = Buffer.from(logoRaster.data, "base64");
  if (logoRaster.width > maxWidth || bitmap.length > MAX_LOGO_BYTES
    || bitmap.length !== rowBytes * logoRaster.height) {
    throw new Error("The receipt logo exceeds the supported thermal print size.");
  }
  return { width: logoRaster.width, height: logoRaster.height, bitmap };
}

function validateReceipt(receipt) {
  if (!receipt || typeof receipt !== "object" || !receipt.sale || !receipt.business
    || !Array.isArray(receipt.items) || !Array.isArray(receipt.payments)
    || receipt.items.length > 500 || receipt.payments.length > 20) {
    throw new Error("Receipt data is incomplete or exceeds the supported limits.");
  }
  const requiredText = [
    receipt.sale.receiptNumber,
    receipt.sale.createdAt,
    receipt.business.name,
  ];
  if (requiredText.some((value) => typeof value !== "string" || value.length > 512)) {
    throw new Error("Receipt data contains an invalid business or transaction field.");
  }
  for (const item of receipt.items) {
    if (!item || typeof item.name !== "string" || item.name.length > 512) {
      throw new Error("Receipt data contains an invalid product description.");
    }
    money(item.quantity);
    money(item.unitPrice);
    money(item.lineTotal);
  }
  for (const payment of receipt.payments) {
    if (!payment || typeof payment.method !== "string" || payment.method.length > 80) {
      throw new Error("Receipt data contains an invalid payment method.");
    }
    money(payment.amount);
    if (payment.reference !== null && payment.reference !== undefined
      && (typeof payment.reference !== "string" || payment.reference.length > 256)) {
      throw new Error("Receipt data contains an invalid payment reference.");
    }
  }
  money(receipt.sale.subtotal);
  money(receipt.sale.discount);
  money(receipt.sale.tax);
  money(receipt.sale.total);
  money(receipt.sale.changeDue);
  if (receipt.sale.cashReceived !== null) money(receipt.sale.cashReceived);
}

function buildEscPosReceipt(receipt, paperWidthMm = 80, options = {}) {
  if (paperWidthMm !== 58 && paperWidthMm !== 80) {
    throw new Error("Receipt paper width must be 58mm or 80mm.");
  }
  validateReceipt(receipt);

  const columns = paperWidthMm === 58 ? 32 : 48;
  const logo = parseLogoRaster(options.logoRaster, paperWidthMm);
  const chunks = [];
  const raw = (...bytes) => chunks.push(Buffer.from(bytes));
  const text = (value) => chunks.push(Buffer.from(printableText(value), "ascii"));
  const line = (value = "") => {
    text(value);
    raw(0x0a);
  };
  const centered = (value, bold = false) => {
    raw(ESC, 0x61, 0x01);
    if (bold) raw(ESC, 0x45, 0x01);
    wrapText(value, columns).forEach(line);
    if (bold) raw(ESC, 0x45, 0x00);
    raw(ESC, 0x61, 0x00);
  };
  const separator = () => line("-".repeat(columns));
  const pair = (label, amount) => fitColumns(label, amount, columns).forEach(line);
  const completedPayments = receipt.payments.filter((payment) => payment.status === "completed");
  const amountPaid = completedPayments.reduce((total, payment) => total + Number(payment.amount), 0);

  raw(ESC, 0x40);
  if (logo) {
    const rowBytes = Math.ceil(logo.width / 8);
    raw(ESC, 0x61, 0x01, GS, 0x76, 0x30, 0x00,
      rowBytes & 0xff, rowBytes >> 8, logo.height & 0xff, logo.height >> 8);
    chunks.push(logo.bitmap, Buffer.from([0x0a]));
    raw(ESC, 0x61, 0x00);
  }
  centered(receipt.business.name, true);
  if (receipt.business.address) centered(receipt.business.address);
  if (receipt.business.phone) centered(receipt.business.phone);
  separator();
  pair("Receipt", receipt.sale.receiptNumber);
  pair("Date", new Date(receipt.sale.createdAt).toLocaleString("en-KE"));
  pair("Cashier", receipt.sale.cashier);
  if (receipt.sale.customer) pair("Customer", receipt.sale.customer);
  separator();

  for (const item of receipt.items) {
    wrapText(item.name, columns).forEach(line);
    fitColumns(`${item.quantity} x ${money(item.unitPrice)}`, money(item.lineTotal), columns).forEach(line);
  }

  separator();
  pair("Subtotal", money(receipt.sale.subtotal));
  pair("Discount", `-${money(receipt.sale.discount)}`);
  pair("Tax / VAT", money(receipt.sale.tax));
  raw(ESC, 0x45, 0x01);
  pair("GRAND TOTAL", money(receipt.sale.total));
  raw(ESC, 0x45, 0x00);
  separator();
  for (const payment of completedPayments) {
    const method = printableText(payment.method).replaceAll("_", " ").toUpperCase();
    pair(method, money(payment.amount));
    if (payment.reference) {
      wrapText(`Reference: ${payment.reference}`, columns).forEach(line);
    }
  }
  pair("Amount paid", money(amountPaid));
  if (receipt.sale.cashReceived !== null) pair("Cash received", money(receipt.sale.cashReceived));
  const change = Number(receipt.sale.changeDue);
  pair(change > 0 ? "Change" : "Balance", money(change));
  separator();
  centered("Thank you for shopping with us!", true);
  raw(ESC, 0x61, 0x00, ESC, 0x64, 0x03, GS, 0x56, 0x00);
  return Buffer.concat(chunks);
}

module.exports = {
  buildEscPosReceipt,
  parseLogoRaster,
  THERMAL_PRINTER,
  MAX_LOGO_BYTES,
};
