const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DEFAULT_PRINTER_SETTINGS,
  normalizePrinterSettings,
  parseWindowsPrinterInventory,
} = require("./printer-management.cjs");

test("printer settings restore safe defaults and preserve supported choices", () => {
  assert.deepEqual(normalizePrinterSettings(), { ...DEFAULT_PRINTER_SETTINGS });
  assert.deepEqual(normalizePrinterSettings({
    printerName: "  Xprinter XP-80  ",
    paperWidthMm: 58,
    automaticDetection: false,
    automaticReceiptPrinting: false,
  }), {
    printerName: "Xprinter XP-80",
    paperWidthMm: 58,
    automaticDetection: false,
    automaticReceiptPrinting: false,
  });
  assert.equal(normalizePrinterSettings({ paperWidthMm: 99 }).paperWidthMm, 80);
});

test("printer inventory parsing preserves hardware and queue driver metadata", () => {
  const inventory = parseWindowsPrinterInventory(JSON.stringify({
    devices: [{
      name: "Xprinter USB Printer P",
      deviceId: "USB\\VID_0483&PID_5743\\DEVICE",
      class: "USB",
      status: "OK",
      manufacturer: "Microsoft",
      hardwareIds: ["USB\\VID_0483&PID_5743&REV_0100", "USB\\VID_0483&PID_5743"],
      problemCode: 0,
    }],
    queues: [{
      name: "Xprinter XP-80",
      driverName: "Xprinter XP-80",
      portName: "USB004",
      printerStatus: 3,
      workOffline: false,
    }],
    drivers: [{
      name: "Xprinter XP-A160H",
      driverPath: "C:\\Windows\\System32\\DriverStore\\FileRepository\\xprinter.dll",
      platform: "Windows x64",
      version: 3,
    }],
  }));
  assert.equal(inventory.devices[0].manufacturer, "Microsoft");
  assert.deepEqual(inventory.devices[0].hardwareIds, [
    "USB\\VID_0483&PID_5743&REV_0100",
    "USB\\VID_0483&PID_5743",
  ]);
  assert.equal(inventory.queues[0].driverName, "Xprinter XP-80");
  assert.equal(inventory.queues[0].portName, "USB004");
  assert.equal(inventory.drivers[0].name, "Xprinter XP-A160H");
});

test("printer inventory parsing rejects malformed records", () => {
  assert.throws(() => parseWindowsPrinterInventory("not json"), /unreadable printer inventory/);
  assert.throws(() => parseWindowsPrinterInventory(JSON.stringify({
    devices: [{ name: 7 }],
    queues: [],
  })), /invalid printer inventory field: name/);
});
