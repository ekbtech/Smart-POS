const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DEFAULT_PRINTER_SETTINGS,
  getPrinterLiveStatus,
  getPrinterConnectionType,
  getPrinterIpAddress,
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

test("printer settings preserve a verified physical-printer identity", () => {
  assert.deepEqual(normalizePrinterSettings({
    printerName: "XP-80C",
    printerIdentity: { key: "pnpdeviceid", value: "USBPRINT\\XPRINTER_MODEL\\SERIAL_0815" },
  }), {
    printerName: "XP-80C",
    printerIdentity: { key: "pnpdeviceid", value: "usbprint\\xprinter_model\\serial_0815" },
    paperWidthMm: 80,
    automaticDetection: true,
    automaticReceiptPrinting: true,
  });
  assert.throws(() => normalizePrinterSettings({
    printerName: "XP-80C",
    printerIdentity: { key: "queueName", value: "XP-80C" },
  }), /invalid printer identity/);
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
      spoolerStatus: "Normal",
      jobCount: 0,
      portName: "USB004",
      ipAddress: "",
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
  assert.equal(inventory.queues[0].spoolerStatus, "Normal");
  assert.equal(inventory.queues[0].jobCount, 0);
  assert.equal(inventory.queues[0].portName, "USB004");
  assert.equal(inventory.queues[0].ipAddress, "");
  assert.equal(inventory.drivers[0].name, "Xprinter XP-A160H");
});

test("printer inventory retains shared queue and Windows driver metadata", () => {
  const inventory = parseWindowsPrinterInventory(JSON.stringify({
    devices: [],
    queues: [{
      name: "\\\\print-server\\FrontDesk",
      driverName: "HP Universal Printing PCL 6",
      manufacturer: "HP",
      portName: "WSD-1234",
      ipAddress: "",
      printerStatus: null,
      extendedPrinterStatus: null,
      detectedErrorState: null,
      workOffline: null,
      isDefault: null,
      pnpDeviceId: "",
      shared: false,
      shareName: "",
      computerName: "print-server",
      spoolerType: "Connection",
      jobs: [],
    }],
    drivers: [{
      name: "HP Universal Printing PCL 6",
      manufacturer: "HP",
      driverPath: "C:\\Windows\\System32\\DriverStore\\FileRepository\\hp.dll",
      platform: "Windows x64",
      version: 3,
    }],
    warnings: ["PnP status could not be queried."],
  }));
  assert.equal(inventory.queues[0].manufacturer, "HP");
  assert.equal(inventory.queues[0].isDefault, null);
  assert.equal(inventory.queues[0].computerName, "print-server");
  assert.equal(inventory.drivers[0].manufacturer, "HP");
  assert.deepEqual(inventory.warnings, ["PnP status could not be queried."]);
  assert.equal(getPrinterConnectionType("WSD-1234", inventory.queues[0]), "Shared");
});

test("printer inventory parsing rejects malformed records", () => {
  assert.throws(() => parseWindowsPrinterInventory("not json"), /unreadable printer inventory/);
  assert.throws(() => parseWindowsPrinterInventory(JSON.stringify({
    devices: [{ name: 7 }],
    queues: [],
  })), /invalid printer inventory field: name/);
});

test("live printer status uses spooler health without requiring a USB identifier", () => {
  assert.deepEqual(getPrinterLiveStatus({
    spoolerStatus: "Normal",
    jobCount: 0,
    workOffline: false,
    printerStatus: null,
    extendedPrinterStatus: null,
    detectedErrorState: null,
    jobs: [],
  }), { label: "Idle", isConnected: true, canPrint: true });
  assert.deepEqual(getPrinterLiveStatus({
    spoolerStatus: "Normal",
    jobCount: 0,
    workOffline: false,
    printerStatus: 7,
    extendedPrinterStatus: 7,
    detectedErrorState: 9,
    jobs: [],
  }), { label: "Idle", isConnected: true, canPrint: true });
  assert.deepEqual(getPrinterLiveStatus({
    workOffline: false,
    printerStatus: 3,
    extendedPrinterStatus: 3,
    detectedErrorState: 2,
    jobs: [],
  }), { label: "Idle", isConnected: true, canPrint: true });
  assert.deepEqual(getPrinterLiveStatus({
    workOffline: true,
    printerStatus: 7,
    extendedPrinterStatus: 7,
    detectedErrorState: 7,
    jobs: [],
  }), { label: "Offline", isConnected: false, canPrint: false });
  assert.deepEqual(getPrinterLiveStatus({
    workOffline: false,
    printerStatus: 3,
    extendedPrinterStatus: 12,
    detectedErrorState: 4,
    jobs: [],
  }), { label: "Paper Out", isConnected: true, canPrint: false });
  assert.deepEqual(getPrinterLiveStatus({
    workOffline: false,
    printerStatus: 3,
    extendedPrinterStatus: 3,
    detectedErrorState: 2,
    jobs: [{ status: "Printing", statusMask: 16 }],
  }), { label: "Printing", isConnected: true, canPrint: true });
  assert.deepEqual(getPrinterLiveStatus({
    spoolerStatus: "Paused",
    jobs: [],
  }), { label: "Paused", isConnected: true, canPrint: false });
  assert.deepEqual(getPrinterLiveStatus({
    spoolerStatus: "Error",
    jobs: [],
  }), { label: "Error", isConnected: true, canPrint: false });
  assert.deepEqual(getPrinterLiveStatus({
    spoolerStatus: "",
    jobs: [],
  }), { label: "Installed", isConnected: false, canPrint: false });
  assert.deepEqual(getPrinterLiveStatus({
    workOffline: null,
    printerStatus: null,
    extendedPrinterStatus: null,
    detectedErrorState: null,
    jobs: [],
  }), { label: "Installed", isConnected: false, canPrint: false });
});

test("printer connection type identifies USB, COM and network ports", () => {
  assert.equal(getPrinterConnectionType("USB005"), "USB");
  assert.equal(getPrinterConnectionType("COM3:"), "Serial / COM");
  assert.equal(getPrinterConnectionType("WSD-1234"), "Network");
  assert.equal(getPrinterConnectionType("PORTPROMPT:"), "Virtual");
  assert.equal(getPrinterConnectionType(""), "Unknown");
  assert.equal(getPrinterConnectionType("WSD-1234", { shared: true }), "Network / Shared");
  assert.equal(getPrinterConnectionType("WSD-1234", { computerName: "print-server" }), "Shared");
  assert.equal(getPrinterConnectionType("WSD-1234", { spoolerType: "2" }), "Shared");
});

test("network printer IPs are shown only when Windows reports a valid address", () => {
  assert.equal(getPrinterIpAddress({ ipAddress: "192.168.1.25", portName: "IP_192.168.1.25" }), "192.168.1.25");
  assert.equal(getPrinterIpAddress({ portName: "IP_10.0.0.8" }), "10.0.0.8");
  assert.equal(getPrinterIpAddress({ ipAddress: "not-an-ip", portName: "WSD-1234" }), "");
});
