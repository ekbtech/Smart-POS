"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createPrinterService } = require("../src/service.cjs");

const queue = (name = "Thermal Receipt", overrides = {}) => ({
  name,
  driverName: "ESC/POS Printer Driver",
  portName: "USB004",
  printerStatus: 3,
  extendedPrinterStatus: 3,
  detectedErrorState: 2,
  workOffline: false,
  isDefault: true,
  pnpDeviceId: "USBPRINT\\XPRINTER_MODEL\\SERIAL_0815",
  jobs: [],
  ...overrides,
});

const device = (name = "Xprinter USB Printer", overrides = {}) => ({
  name,
  deviceId: "USBPRINT\\XPRINTER_MODEL\\SERIAL_0815",
  class: "USB",
  status: "OK",
  manufacturer: "Xprinter",
  hardwareIds: ["USBPRINT\\XPRINTER_MODEL"],
  compatibleIds: [],
  problemCode: 0,
  ...overrides,
});

async function reservePort() {
  const net = require("node:net");
  const listener = net.createServer();
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

async function setupService(t, options = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "smart-pos-printer-agent-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const port = await reservePort();
  const configPath = path.join(directory, "service-config.json");
  let printCalls = 0;
  const service = createPrinterService({
    configPath,
    port,
    allowedOrigins: options.allowedOrigins,
    deviceEvents: false,
    queryWindowsPrinterInventory: options.query ?? (async () => ({
      devices: [device()],
      queues: [queue()],
      drivers: [{ name: "ESC/POS Printer Driver", driverPath: "driver.dll", platform: "Windows x64", version: 1 }],
      sampledAt: new Date().toISOString(),
    })),
    printRawReceipt: options.print ?? (async (_printerName, bytes) => {
      printCalls += 1;
      if (options.delay) await new Promise((resolve) => setTimeout(resolve, options.delay));
      return { jobId: printCalls, bytesWritten: bytes.length };
    }),
  });
  await service.start();
  t.after(() => service.close());
  await assert.rejects(readFile(path.join(directory, "pairing-code.txt")), { code: "ENOENT" });
  const origin = options.origin ?? "http://172.17.208.1:5173";
  const baseUrl = `http://127.0.0.1:${port}`;
  const session = await fetch(`${baseUrl}/session`, { headers: { Origin: origin } });
  assert.equal(session.status, 200);
  const { token } = await session.json();
  const headers = { Origin: origin, Authorization: `Bearer ${token}` };
  return { baseUrl, configPath, headers, origin, printCalls: () => printCalls, service };
}

function receipt(id = 42) {
  return {
    sale: {
      id,
      receiptNumber: `SP-${id}`,
      subtotal: "10.00",
      discount: "0.00",
      tax: "0.00",
      total: "10.00",
      createdAt: "2026-01-01T10:00:00.000Z",
      cashier: "Test Cashier",
      customer: null,
      cashReceived: "10.00",
      changeDue: "0.00",
    },
    business: { name: "Test Shop", address: "", phone: "", logoUrl: null },
    items: [{ id: 1, name: "Item", quantity: "1", unitPrice: "10.00", lineTotal: "10.00" }],
    payments: [{ method: "cash", amount: "10.00", status: "completed", reference: null }],
  };
}

test("spooler-idle queues remain printable without a USB identifier", async (t) => {
  const context = await setupService(t, {
    query: async () => ({
      devices: [],
      queues: [queue("Thermal Receipt", {
        spoolerStatus: "Normal",
        jobCount: 0,
        printerStatus: null,
        extendedPrinterStatus: null,
        detectedErrorState: null,
        workOffline: false,
        pnpDeviceId: "",
      })],
      drivers: [{ name: "ESC/POS Printer Driver", manufacturer: "Xprinter" }],
    }),
  });
  const response = await fetch(`${context.baseUrl}/api/printers`, { headers: context.headers });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.printers[0].name, "Thermal Receipt");
  assert.equal(result.printers[0].manufacturer, "Xprinter");
  assert.equal(result.printers[0].connectionType, "USB");
  assert.equal(result.printers[0].status, "Idle");
  assert.equal(result.printers[0].isConnected, true);
  assert.equal(result.printers[0].canPrint, true);
  assert.equal(result.printers[0].identity.key, "queue");
  assert.equal(result.selectedPrinterName, "");
  assert.equal(result.role, "receipt");

  const savedSettings = await fetch(`${context.baseUrl}/api/settings`, {
    method: "PUT",
    headers: { ...context.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ printerRoles: { receipt: { printerName: "Thermal Receipt" } } }),
  });
  assert.equal(savedSettings.status, 200);
  const printResponse = await fetch(`${context.baseUrl}/api/print`, {
    method: "POST",
    headers: {
      ...context.headers,
      "Content-Type": "application/json",
      "Idempotency-Key": "sale:idle-no-device-id",
    },
    body: JSON.stringify({ receipt: receipt(45) }),
  });
  assert.equal(printResponse.status, 200);
  assert.equal(context.printCalls(), 1);
});

test("a renamed queue follows a unique PnP device identity, not its USB port name", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "smart-pos-printer-rename-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const configPath = path.join(directory, "service-config.json");
  await writeFile(configPath, JSON.stringify({
    version: 1,
    settings: {
      printerName: "Old Queue Name",
      printerIdentity: { key: "serialnumber", value: "serial_0815" },
      paperWidthMm: 80,
      automaticDetection: true,
      automaticReceiptPrinting: true,
      printerRoles: { receipt: { printerName: "Old Queue Name", printerIdentity: { key: "serialnumber", value: "serial_0815" } }, invoice: { printerName: "" } },
    },
    sessions: [],
    jobs: [],
  }));
  const service = createPrinterService({
    configPath,
    queryWindowsPrinterInventory: async () => ({
      devices: [device()],
      queues: [queue("New Queue Name", { portName: "USB005" })],
      drivers: [],
    }),
  });
  const result = await service.getDiscovery(true);
  assert.equal(result.selectedPrinterName, "New Queue Name");
  assert.equal(result.printers[0].portName, "USB005");
  const saved = JSON.parse(await readFile(configPath, "utf8"));
  assert.equal(saved.settings.printerName, "New Queue Name");
  await service.close();
});

test("a missing saved queue is unavailable instead of switching to a different device", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "smart-pos-printer-disconnect-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const configPath = path.join(directory, "service-config.json");
  await writeFile(configPath, JSON.stringify({
    version: 1,
    settings: {
      printerName: "Saved Printer",
      printerIdentity: { key: "serialnumber", value: "serial_0815" },
      paperWidthMm: 80,
      automaticDetection: true,
      automaticReceiptPrinting: true,
      printerRoles: { receipt: { printerName: "Saved Printer", printerIdentity: { key: "serialnumber", value: "serial_0815" } }, invoice: { printerName: "" } },
    },
    sessions: [],
    jobs: [],
  }));
  const service = createPrinterService({
    configPath,
    queryWindowsPrinterInventory: async () => ({
      devices: [device("Different Model", { deviceId: "USBPRINT\\OTHER\\SERIAL" })],
      queues: [queue("Different Printer", { pnpDeviceId: "USBPRINT\\OTHER\\SERIAL" })],
      drivers: [],
    }),
  });
  const result = await service.getDiscovery(true);
  assert.equal(result.selectedPrinterName, "Saved Printer");
  assert.equal(result.printers.find((printer) => printer.name === "Saved Printer").status, "Unavailable");
  assert.equal(result.printers.find((printer) => printer.name === "Saved Printer").canPrint, false);
  await service.close();
});

test("local API requires an origin-bound session and persists role settings", async (t) => {
  const context = await setupService(t);
  const unauthenticated = await fetch(`${context.baseUrl}/api/printers`, {
    headers: { Origin: context.origin },
  });
  assert.equal(unauthenticated.status, 401);

  const wrongOrigin = await fetch(`${context.baseUrl}/api/printers`, {
    headers: { ...context.headers, Origin: "https://attacker.example" },
  });
  assert.equal(wrongOrigin.status, 401);

  const selected = await fetch(`${context.baseUrl}/api/settings`, {
    method: "PUT",
    headers: { ...context.headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      printerRoles: {
        receipt: { printerName: "Thermal Receipt" },
        invoice: { printerName: "Thermal Receipt" },
      },
    }),
  });
  assert.equal(selected.status, 200);
  const savedSettings = await selected.json();
  assert.equal(savedSettings.printerRoles.receipt.printerName, "Thermal Receipt");
  assert.equal(savedSettings.printerRoles.invoice.printerName, "Thermal Receipt");
});

test("identical concurrent and retried sale jobs do not submit duplicates", async (t) => {
  const context = await setupService(t, { delay: 50 });
  const savedSettings = await fetch(`${context.baseUrl}/api/settings`, {
    method: "PUT",
    headers: { ...context.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ printerRoles: { receipt: { printerName: "Thermal Receipt" } } }),
  });
  assert.equal(savedSettings.status, 200);
  const send = () => fetch(`${context.baseUrl}/api/print`, {
    method: "POST",
    headers: {
      ...context.headers,
      "Content-Type": "application/json",
      "Idempotency-Key": "sale:42",
    },
    body: JSON.stringify({ receipt: receipt() }),
  });
  const [first, concurrent] = await Promise.all([send(), send()]);
  assert.equal(first.status, 200);
  assert.equal(concurrent.status, 200);
  assert.equal(context.printCalls(), 1);
  assert.equal((await concurrent.json()).duplicate, true);
  const replay = await send();
  assert.equal((await replay.json()).duplicate, true);
  assert.equal(context.printCalls(), 1);

  const jobs = await fetch(`${context.baseUrl}/api/jobs`, { headers: context.headers });
  assert.equal((await jobs.json())[0].status, "submitted");
});

test("failed prints are logged and surfaced for a deliberate new retry", async (t) => {
  const context = await setupService(t, {
    print: async () => { throw new Error("Windows spooler error 1801"); },
  });
  const savedSettings = await fetch(`${context.baseUrl}/api/settings`, {
    method: "PUT",
    headers: { ...context.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ printerRoles: { receipt: { printerName: "Thermal Receipt" } } }),
  });
  assert.equal(savedSettings.status, 200);
  const response = await fetch(`${context.baseUrl}/api/print`, {
    method: "POST",
    headers: {
      ...context.headers,
      "Content-Type": "application/json",
      "Idempotency-Key": "sale:43",
    },
    body: JSON.stringify({ receipt: receipt(43) }),
  });
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /1801/);
  const jobs = await fetch(`${context.baseUrl}/api/jobs`, { headers: context.headers });
  const [job] = await jobs.json();
  assert.equal(job.status, "failed");
  assert.match(job.error, /1801/);
});

test("paused spooler queues are not submitted print jobs", async (t) => {
  const context = await setupService(t, {
    query: async () => ({
      devices: [],
      queues: [queue("Thermal Receipt", {
        spoolerStatus: "Paused",
        printerStatus: null,
        extendedPrinterStatus: null,
        detectedErrorState: null,
        pnpDeviceId: "",
      })],
      drivers: [],
    }),
  });
  const savedSettings = await fetch(`${context.baseUrl}/api/settings`, {
    method: "PUT",
    headers: { ...context.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ printerRoles: { receipt: { printerName: "Thermal Receipt" } } }),
  });
  assert.equal(savedSettings.status, 200);
  const response = await fetch(`${context.baseUrl}/api/print`, {
    method: "POST",
    headers: {
      ...context.headers,
      "Content-Type": "application/json",
      "Idempotency-Key": "sale:paused",
    },
    body: JSON.stringify({ receipt: receipt(44) }),
  });
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /paused and is not ready/);
  assert.equal(context.printCalls(), 0);
});

test("unapproved origins cannot obtain an automatic local session", async (t) => {
  const context = await setupService(t);
  const invalidOrigin = await fetch(`${context.baseUrl}/session`, {
    headers: { Origin: "http://attacker.example:5173" },
  });
  assert.equal(invalidOrigin.status, 403);
  const privateOriginWrongPort = await fetch(`${context.baseUrl}/session`, {
    headers: { Origin: "http://172.17.208.1:8080" },
  });
  assert.equal(privateOriginWrongPort.status, 403);
  const outsideViteFallbackRange = await fetch(`${context.baseUrl}/session`, {
    headers: { Origin: "http://172.17.208.1:5176" },
  });
  assert.equal(outsideViteFallbackRange.status, 403);
  const arbitraryHttpsOrigin = await fetch(`${context.baseUrl}/session`, {
    headers: { Origin: "https://attacker.example" },
  });
  assert.equal(arbitraryHttpsOrigin.status, 403);
});

test("private IPv4 Vite development ports automatically authorize and discover printers", async (t) => {
  for (const port of [5173, 5174, 5175]) {
    const origin = `http://172.17.208.1:${port}`;
    const context = await setupService(t, { origin });
    const health = await fetch(`${context.baseUrl}/health`, { headers: { Origin: origin } });
    assert.equal(health.status, 200);
    assert.equal(health.headers.get("access-control-allow-origin"), origin);
    const discovery = await fetch(`${context.baseUrl}/api/printers`, { headers: context.headers });
    assert.equal(discovery.status, 200);
    assert.deepEqual((await discovery.json()).printers.map((printer) => printer.name), ["Thermal Receipt"]);
  }
});

test("production HTTPS origin must be explicitly configured", async (t) => {
  const origin = "https://pos.example.test";
  const context = await setupService(t, { origin, allowedOrigins: origin });
  const discovery = await fetch(`${context.baseUrl}/api/printers`, { headers: context.headers });
  assert.equal(discovery.status, 200);
});
