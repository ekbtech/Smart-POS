"use strict";

const http = require("node:http");
const { createHash, randomBytes, randomUUID, timingSafeEqual } = require("node:crypto");
const { mkdir, readFile, rename, rm, writeFile } = require("node:fs/promises");
const { existsSync } = require("node:fs");
const path = require("node:path");
const printerManagementCandidates = [
  path.resolve(__dirname, "../../desktop/printer-management.cjs"),
  path.resolve(__dirname, "../desktop/printer-management.cjs"),
];
const printerManagementPath = printerManagementCandidates.find(existsSync);
if (!printerManagementPath) {
  throw new Error("Windows printer inventory module was not included with the local printer agent.");
}
const {
  getPrinterConnectionType,
  getPrinterDevice,
  getPrinterIdentity,
  getPrinterIpAddress,
  getPrinterLiveStatus,
  normalizePrinterSettings,
  queryWindowsPrinterInventory,
} = require(printerManagementPath);
const { buildEscPosReceipt, THERMAL_PRINTER } = require("./escpos.cjs");
const { printRawReceipt } = require("./windows-spooler.cjs");
const { createWindowsDeviceMonitor } = require("./windows-device-monitor.cjs");

const PORT = Number(process.env.SMARTPOS_PRINT_SERVICE_PORT ?? 17640);
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_AUTHORIZED_ORIGINS = 32;
const MAX_JOBS = 500;
const DISCOVERY_INTERVAL_MS = 5_000;
const POLL_INTERVAL_MS = 5_000;
const DEFAULT_SETTINGS = Object.freeze({
  printerName: "",
  printerIdentity: undefined,
  paperWidthMm: 80,
  automaticDetection: true,
  automaticReceiptPrinting: true,
  printerRoles: {
    receipt: { printerName: "", printerIdentity: undefined },
    invoice: { printerName: "", printerIdentity: undefined },
  },
});
const ALLOWED_ROLES = new Set(["receipt", "invoice"]);

function getDefaultConfigPath() {
  const programData = process.env.ProgramData ?? process.env.PROGRAMDATA;
  return path.join(
    process.env.LOCALAPPDATA ?? programData ?? process.env.HOME ?? process.cwd(),
    "Smart POS Printer Service",
    "service-config.json",
  );
}

function digest(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function secureEqual(left, right) {
  const a = Buffer.from(String(left ?? ""));
  const b = Buffer.from(String(right ?? ""));
  return a.length === b.length && timingSafeEqual(a, b);
}

function isPrivateIPv4(hostname) {
  if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(hostname)) return false;
  const octets = hostname.split(".").map(Number);
  if (octets.some((octet) => octet > 255)) return false;
  return octets[0] === 10
    || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
    || (octets[0] === 192 && octets[1] === 168);
}

function isAllowedOrigin(origin, allowedOriginList) {
  if (typeof origin !== "string" || origin.length > 512 || origin === "null") return false;
  if (origin === "smartpos://app") return true;
  try {
    const parsed = new URL(origin);
    if (parsed.origin !== origin) return false;
    if (parsed.protocol === "https:") {
      return allowedOriginList
        .split(",")
        .map((allowed) => allowed.trim())
        .includes(origin);
    }
    return parsed.protocol === "http:"
      && ["5173", "5174", "5175"].includes(parsed.port)
      && (parsed.hostname === "localhost"
        || parsed.hostname === "127.0.0.1"
        || isPrivateIPv4(parsed.hostname));
  } catch {
    return false;
  }
}

function isLoopbackRequest(request, port = PORT) {
  const remoteAddress = request.socket.remoteAddress;
  const host = String(request.headers.host ?? "").toLowerCase();
  return ["127.0.0.1", "::ffff:127.0.0.1", "::1"].includes(remoteAddress)
    && (host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`);
}

function normalizeSettings(value = {}) {
  const settings = normalizePrinterSettings(value);
  const roles = value?.printerRoles && typeof value.printerRoles === "object" ? value.printerRoles : {};
  const receipt = roles.receipt && typeof roles.receipt === "object"
    ? roles.receipt
    : { printerName: settings.printerName, printerIdentity: settings.printerIdentity };
  const invoice = roles.invoice && typeof roles.invoice === "object" ? roles.invoice : {};
  const normalizeRole = (role) => ({
    printerName: typeof role.printerName === "string" ? role.printerName.trim() : "",
    ...(normalizeRoleIdentity(role.printerIdentity) ? { printerIdentity: normalizeRoleIdentity(role.printerIdentity) } : {}),
  });
  const receiptRole = normalizeRole({
    printerName: settings.printerName || receipt.printerName,
    printerIdentity: settings.printerIdentity ?? receipt.printerIdentity,
  });
  return {
    ...settings,
    printerName: receiptRole.printerName,
    ...(receiptRole.printerIdentity ? { printerIdentity: receiptRole.printerIdentity } : {}),
    printerRoles: { receipt: receiptRole, invoice: normalizeRole(invoice) },
  };
}

function normalizeRoleIdentity(identity) {
  const allowedKeys = new Set(["pnpdeviceid", "hardwareid", "deviceid", "serialnumber", "queue"]);
  if (identity === undefined || identity === null) return undefined;
  if (!identity || typeof identity !== "object" || Array.isArray(identity)
    || !allowedKeys.has(identity.key)
    || typeof identity.value !== "string" || !identity.value.trim() || identity.value.length > 512) {
    throw new Error("Printer settings contain an invalid printer identity.");
  }
  return { key: identity.key, value: identity.value.trim().toLowerCase() };
}

function resolvePrinterRename(settings, queues) {
  let changed = false;
  const printerRoles = { ...settings.printerRoles };
  for (const roleName of ALLOWED_ROLES) {
    const role = printerRoles[roleName];
    if (!role?.printerName || queues.some((queue) => queue.name === role.printerName)) continue;
    const identity = role.printerIdentity;
    if (!identity || !["pnpdeviceid", "serialnumber"].includes(identity.key)) continue;
    const matches = queues.filter((queue) =>
      queue.identity?.key === identity.key && queue.identity.value === identity.value);
    if (matches.length !== 1) continue;
    printerRoles[roleName] = {
      printerName: matches[0].name,
      printerIdentity: matches[0].identity,
    };
    changed = true;
  }
  if (!changed) return settings;
  const receipt = printerRoles.receipt;
  return normalizeSettings({
    ...settings,
    printerName: receipt.printerName,
    printerIdentity: receipt.printerIdentity,
    printerRoles,
  });
}

function createTestReceipt() {
  const now = new Date().toISOString();
  return {
    sale: {
      id: 0,
      receiptNumber: "PRINTER-TEST",
      subtotal: "1.00",
      discount: "0.00",
      tax: "0.00",
      total: "1.00",
      status: "completed",
      createdAt: now,
      cashier: "Smart POS",
      customer: null,
      branch: "Printer configuration",
      cashReceived: "1.00",
      changeDue: "0.00",
    },
    business: { name: "Smart POS printer test", phone: "", address: "80mm receipt test", logoUrl: null },
    items: [{ id: 0, sku: "TEST", name: "Printer test page", quantity: "1", unitPrice: "1.00", lineTotal: "1.00" }],
    payments: [{ method: "test", amount: "1.00", status: "completed", reference: null }],
  };
}

function createPrinterService(options = {}) {
  const configPath = options.configPath ?? process.env.SMARTPOS_PRINT_SERVICE_CONFIG ?? getDefaultConfigPath();
  const allowedOriginList = options.allowedOrigins ?? process.env.SMARTPOS_ALLOWED_ORIGINS ?? "";
  const originAllowed = (origin) => isAllowedOrigin(origin, allowedOriginList);
  const inventoryQuery = options.queryWindowsPrinterInventory ?? queryWindowsPrinterInventory;
  const rawPrinter = options.printRawReceipt ?? printRawReceipt;
  const deviceMonitorFactory = options.createWindowsDeviceMonitor ?? createWindowsDeviceMonitor;
  const port = options.port ?? PORT;
  let config;
  let configInitializationPromise;
  let persistQueue = Promise.resolve();
  let inventory;
  let inventoryCheckedAt = 0;
  let inventoryPromise;
  let lastScanError = "";
  let server;
  let monitor;
  let deviceMonitor;
  let refreshDebounce;
  const inFlightJobs = new Map();

  async function persistConfig() {
    const snapshot = `${JSON.stringify(config, null, 2)}\n`;
    const persist = persistQueue.then(async () => {
      const directory = path.dirname(configPath);
      await mkdir(directory, { recursive: true });
      const temporaryPath = `${configPath}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporaryPath, snapshot, { encoding: "utf8", mode: 0o600, flag: "wx" });
        await rename(temporaryPath, configPath);
      } catch (error) {
        await rm(temporaryPath, { force: true });
        throw error;
      }
    });
    persistQueue = persist.catch(() => {});
    await persist;
  }

  async function initialize() {
    if (config) return;
    if (configInitializationPromise) return configInitializationPromise;
    configInitializationPromise = (async () => {
      try {
        const saved = JSON.parse(await readFile(configPath, "utf8"));
        if (!saved || typeof saved !== "object" || saved.version !== 1 || !saved.settings) {
          throw new Error("The printer service configuration is malformed; it was not overwritten.");
        }
        config = {
          version: 1,
          settings: normalizeSettings(saved.settings),
          sessions: (Array.isArray(saved.sessions)
            ? saved.sessions
            : Array.isArray(saved.pairings) ? saved.pairings : []).filter((session) =>
            session && typeof session.origin === "string" && typeof session.tokenHash === "string"),
          jobs: Array.isArray(saved.jobs) ? saved.jobs.slice(-MAX_JOBS) : [],
        };
        for (const job of config.jobs) {
          if (!job || typeof job.idempotencyKey !== "string" || typeof job.status !== "string") {
            throw new Error("The printer service job log is malformed; it was not overwritten.");
          }
        }
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        config = {
          version: 1,
          settings: { ...DEFAULT_SETTINGS },
          sessions: [],
          jobs: [],
        };
        await mkdir(path.dirname(configPath), { recursive: true });
        await persistConfig();
      }
    })();
    try {
      await configInitializationPromise;
    } finally {
      configInitializationPromise = undefined;
    }
  }

  async function getInventory(force = false) {
    await initialize();
    if (inventoryPromise) return inventoryPromise;
    if (!force && inventory && Date.now() - inventoryCheckedAt < DISCOVERY_INTERVAL_MS) return inventory;
    inventoryPromise = Promise.resolve(inventoryQuery())
      .then(async (result) => {
        const queuesByName = new Map();
        const devices = Array.isArray(result?.devices) ? result.devices : [];
        const drivers = Array.isArray(result?.drivers) ? result.drivers : [];
        for (const rawQueue of Array.isArray(result?.queues) ? result.queues : []) {
          if (!rawQueue?.name || queuesByName.has(String(rawQueue.name).toLowerCase())) continue;
          const device = getPrinterDevice(rawQueue, devices);
          const driver = drivers.find((item) => item.name === rawQueue.driverName);
          const identity = getPrinterIdentity(rawQueue, devices);
          const status = getPrinterLiveStatus(rawQueue);
          const queue = {
            ...rawQueue,
            identity,
            device,
            manufacturer: rawQueue.manufacturer || driver?.manufacturer || device?.manufacturer || "",
            model: device?.name || rawQueue.driverName || "Not reported by Windows",
            deviceIdentifier: device?.deviceId || rawQueue.pnpDeviceId || "",
            connectionType: getPrinterConnectionType(rawQueue.portName, rawQueue),
            liveStatus: status.label,
            isConnected: status.isConnected,
            canPrint: status.canPrint,
            lastDetectedAt: new Date().toISOString(),
          };
          queuesByName.set(String(queue.name).toLowerCase(), queue);
        }
        const queues = [...queuesByName.values()];
        const uniqueDevices = devices.length
          ? [...new Map(devices.filter((device) => device?.deviceId)
            .map((device) => [String(device.deviceId).toLowerCase(), device])).values()]
          : [];
        inventory = {
          devices: uniqueDevices,
          queues,
          drivers,
          warnings: Array.isArray(result?.warnings) ? result.warnings : [],
          sampledAt: result?.sampledAt ?? new Date().toISOString(),
        };
        inventoryCheckedAt = Date.now();
        lastScanError = inventory.warnings.join(" ");
        const updatedSettings = resolvePrinterRename(config.settings, queues);
        if (updatedSettings !== config.settings) {
          config.settings = updatedSettings;
          await persistConfig();
        }
        return inventory;
      })
      .catch((error) => {
        lastScanError = error instanceof Error ? error.message : "Windows printer discovery failed.";
        throw error;
      })
      .finally(() => { inventoryPromise = undefined; });
    return inventoryPromise;
  }

  async function getDiscovery(force = false, role = "receipt") {
    await initialize();
    if (!ALLOWED_ROLES.has(role)) {
      throw Object.assign(new Error("The requested printer role is not supported."), { status: 400 });
    }
    const currentInventory = await getInventory(force);
    const roleSettings = config.settings.printerRoles[role];
    const selectedQueue = currentInventory.queues.find((queue) => queue.name === roleSettings.printerName);
    const printers = currentInventory.queues.map((queue) => ({
      name: queue.name,
      type: THERMAL_PRINTER.test(`${queue.name} ${queue.driverName}`) ? "Thermal receipt printer" : "Windows printer",
      manufacturer: queue.manufacturer,
      model: queue.model,
      status: queue.liveStatus,
      isConnected: queue.isConnected,
      canPrint: queue.canPrint,
      isDefault: queue.isDefault,
      connectionType: queue.connectionType,
      ipAddress: getPrinterIpAddress(queue),
      driverName: queue.driverName,
      portName: queue.portName,
      deviceIdentifier: queue.deviceIdentifier,
      pnpDeviceId: queue.pnpDeviceId,
      hardwareIds: queue.device?.hardwareIds ?? [],
      identity: queue.identity,
      lastDetectedAt: queue.lastDetectedAt,
      roles: [...ALLOWED_ROLES].filter((roleName) =>
        config.settings.printerRoles[roleName]?.printerName === queue.name),
    }));
    if (roleSettings.printerName && !selectedQueue) {
      printers.push({
        name: roleSettings.printerName,
        type: THERMAL_PRINTER.test(roleSettings.printerName) ? "Thermal receipt printer" : "Windows printer",
        manufacturer: "",
        model: "Previously configured printer",
        status: "Unavailable",
        isConnected: false,
        canPrint: false,
        isDefault: false,
        connectionType: "Unknown",
        driverName: "",
        portName: "",
        deviceIdentifier: roleSettings.printerIdentity?.value ?? "",
        pnpDeviceId: "",
        hardwareIds: [],
        identity: roleSettings.printerIdentity,
        lastDetectedAt: null,
        roles: [role],
      });
    }
    return {
      printers,
      inventory: currentInventory,
      defaultPrinterName: currentInventory.queues.find((queue) => queue.isDefault === true)?.name ?? "",
      selectedPrinterName: roleSettings.printerName,
      settings: config.settings,
      sampledAt: currentInventory.sampledAt,
      isScanning: Boolean(inventoryPromise),
      lastScanError,
      role,
    };
  }

  async function parseBody(request) {
    const chunks = [];
    let length = 0;
    for await (const chunk of request) {
      length += chunk.length;
      if (length > MAX_BODY_BYTES) {
        throw Object.assign(new Error("Request body exceeds the allowed size."), { status: 413 });
      }
      chunks.push(chunk);
    }
    if (!length) return {};
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw Object.assign(new Error("Request body must contain valid JSON."), { status: 400 });
    }
  }

  function sendJson(response, status, value) {
    response.writeHead(status, {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    response.end(JSON.stringify(value));
  }

  function setCorsHeaders(response, origin) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Idempotency-Key");
    response.setHeader("Access-Control-Max-Age", "300");
    response.setHeader("Access-Control-Allow-Private-Network", "true");
    response.setHeader("Vary", "Origin");
  }

  function getAuthorizedSession(request) {
    const origin = request.headers.origin;
    if (!originAllowed(origin)) return undefined;
    const match = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(String(request.headers.authorization ?? ""));
    if (!match) return undefined;
    const tokenHash = digest(match[1]);
    return config.sessions.find((session) =>
      session.origin === origin && secureEqual(session.tokenHash, tokenHash));
  }

  async function savePrinterSettings(value) {
    await initialize();
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw Object.assign(new Error("Printer settings are invalid."), { status: 400 });
    }
    const candidate = normalizeSettings({ ...config.settings, ...value });
    const inventoryNow = await getInventory(true);
    const inputRoles = value.printerRoles && typeof value.printerRoles === "object"
      ? value.printerRoles
      : { [value.role ?? "receipt"]: { printerName: value.printerName } };
    const nextRoles = { ...candidate.printerRoles };
    for (const [roleName, proposed] of Object.entries(inputRoles)) {
      if (!ALLOWED_ROLES.has(roleName) || !proposed || typeof proposed !== "object") continue;
      const printerName = typeof proposed.printerName === "string" ? proposed.printerName.trim() : "";
      if (!printerName) {
        nextRoles[roleName] = { printerName: "" };
        continue;
      }
      const currentRole = config.settings.printerRoles[roleName];
      if (printerName === currentRole.printerName) {
        nextRoles[roleName] = currentRole;
        continue;
      }
      const selected = inventoryNow.queues.find((queue) => queue.name === printerName);
      if (!selected) {
        throw Object.assign(new Error(`Printer queue "${printerName}" is no longer installed. Refresh and choose a current Windows queue.`), { status: 409 });
      }
      nextRoles[roleName] = {
        printerName: selected.name,
        ...(selected.identity ? { printerIdentity: selected.identity } : {}),
      };
    }
    const receipt = nextRoles.receipt;
    config.settings = normalizeSettings({
      ...candidate,
      printerName: receipt.printerName,
      printerIdentity: receipt.printerIdentity,
      printerRoles: nextRoles,
    });
    await persistConfig();
    return config.settings;
  }

  async function importLegacySettings(value) {
    await initialize();
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw Object.assign(new Error("Legacy printer settings are invalid."), { status: 400 });
    }
    if (config.settings.printerName) return config.settings;
    config.settings = normalizeSettings({ ...DEFAULT_SETTINGS, ...value });
    await persistConfig();
    return config.settings;
  }

  async function removePrinterConfiguration(role = "receipt") {
    await initialize();
    if (!ALLOWED_ROLES.has(role)) {
      throw Object.assign(new Error("The requested printer role is not supported."), { status: 400 });
    }
    const nextRoles = {
      ...config.settings.printerRoles,
      [role]: { printerName: "" },
    };
    const receipt = nextRoles.receipt;
    config.settings = normalizeSettings({
      ...config.settings,
      printerName: receipt.printerName,
      printerIdentity: receipt.printerIdentity,
      printerRoles: nextRoles,
    });
    await persistConfig();
    return config.settings;
  }

  function addJob(job) {
    config.jobs = [...config.jobs, job].slice(-MAX_JOBS);
  }

  async function submitReceipt(receipt, request, testPrint = false, role = "receipt") {
    await initialize();
    if (!ALLOWED_ROLES.has(role)) {
      throw Object.assign(new Error("The requested printer role is not supported."), { status: 400 });
    }
    const discovery = await getDiscovery(true, role);
    const roleSettings = config.settings.printerRoles[role];
    if (!roleSettings.printerName) {
      throw Object.assign(new Error(`No ${role} printer is configured. Select one in Printer Management.`), { status: 409 });
    }
    const queue = discovery.inventory.queues.find((candidate) => candidate.name === roleSettings.printerName);
    if (!queue) {
      throw Object.assign(new Error(`The selected ${role} printer "${roleSettings.printerName}" is unavailable because Windows no longer lists its printer queue.`), { status: 503 });
    }
    if (!queue.canPrint) {
      throw Object.assign(new Error(`The selected ${role} printer "${queue.name}" is ${queue.liveStatus.toLowerCase()} and is not ready to accept a print job.`), { status: 503 });
    }
    const idempotencyKey = testPrint
      ? `test:${randomUUID()}`
      : String(request.headers["idempotency-key"] ?? "");
    if (!testPrint && !/^[A-Za-z0-9:_-]{1,160}$/.test(idempotencyKey)) {
      throw Object.assign(new Error("A valid receipt print idempotency key is required."), { status: 400 });
    }
    const existing = [...config.jobs].reverse().find((job) => job.idempotencyKey === idempotencyKey);
    if (existing?.status === "submitted") return { ...existing.result, duplicate: true };
    const activeJob = inFlightJobs.get(idempotencyKey);
    if (activeJob) return { ...(await activeJob), duplicate: true };
    if (existing?.status === "submitting") {
      throw Object.assign(new Error("This print request has an unresolved spooler submission. Check the Windows print queue before retrying."), { status: 409 });
    }

    const submission = (async () => {
      const job = {
        id: randomUUID(),
        idempotencyKey,
        saleId: testPrint ? null : receipt.sale?.id ?? null,
        receiptNumber: testPrint ? "PRINTER-TEST" : String(receipt.sale?.receiptNumber ?? ""),
        printerName: queue.name,
        role,
        status: "submitting",
        submittedAt: null,
        createdAt: new Date().toISOString(),
        error: null,
        spoolerJobId: null,
      };
      addJob(job);
      await persistConfig();
      try {
        const bytes = buildEscPosReceipt(receipt, config.settings.paperWidthMm, {
          logoRaster: receipt.logoRaster,
        });
        const result = await rawPrinter(queue.name, bytes, {
          documentName: testPrint ? "Smart POS printer test" : `Smart POS ${job.receiptNumber}`,
        });
        job.status = "submitted";
        job.submittedAt = new Date().toISOString();
        job.spoolerJobId = result.jobId;
        job.result = {
          status: "submitted",
          printerName: queue.name,
          jobId: result.jobId,
          submittedAt: job.submittedAt,
          bytesWritten: result.bytesWritten,
          duplicate: false,
        };
        await persistConfig();
        return job.result;
      } catch (error) {
        job.status = "failed";
        job.error = error instanceof Error ? error.message : "The Windows spooler rejected the print request.";
        await persistConfig();
        throw Object.assign(new Error(job.error), { status: 502 });
      }
    })();
    if (!testPrint) inFlightJobs.set(idempotencyKey, submission);
    try {
      return await submission;
    } finally {
      inFlightJobs.delete(idempotencyKey);
    }
  }

  function buildTestReceipt() {
    return createTestReceipt();
  }

  async function handle(request, response) {
    if (!isLoopbackRequest(request, port)) {
      sendJson(response, 403, { error: "Printer service accepts loopback requests only." });
      return;
    }
    const origin = request.headers.origin;
    if (origin && originAllowed(origin)) setCorsHeaders(response, origin);
    if (request.method === "OPTIONS") {
      if (!originAllowed(origin)) {
        sendJson(response, 403, { error: "This application origin is not allowed." });
        return;
      }
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.method === "GET" && request.url === "/health") {
      sendJson(response, 200, { service: "smart-pos-printer-agent", version: 1 });
      return;
    }

    await initialize();
    const url = new URL(request.url, `http://127.0.0.1:${port}`);
    if (request.method === "GET" && url.pathname === "/session") {
      if (!originAllowed(origin)) {
        sendJson(response, 403, { error: "This Smart POS origin is not approved to access the local printer agent." });
        return;
      }
      const existingSessionIndex = config.sessions.findIndex((session) => session.origin === origin);
      if (existingSessionIndex < 0 && config.sessions.length >= MAX_AUTHORIZED_ORIGINS) {
        sendJson(response, 409, { error: "The printer agent has reached its authorized-origin limit." });
        return;
      }
      const token = randomBytes(32).toString("base64url");
      const session = { origin, tokenHash: digest(token), createdAt: new Date().toISOString() };
      if (existingSessionIndex >= 0) config.sessions[existingSessionIndex] = session;
      else config.sessions.push(session);
      await persistConfig();
      sendJson(response, 200, { token, authorized: true });
      return;
    }

    const session = getAuthorizedSession(request);
    if (!session) {
      sendJson(response, 401, { error: "The local printer agent could not authorize this Smart POS session." });
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/printers") {
      const role = url.searchParams.get("role") ?? "receipt";
      sendJson(response, 200, await getDiscovery(false, role));
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/printers/refresh") {
      const body = await parseBody(request);
      sendJson(response, 200, await getDiscovery(true, body.role ?? "receipt"));
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/settings") {
      sendJson(response, 200, config.settings);
      return;
    }
    if (request.method === "PUT" && url.pathname === "/api/settings") {
      sendJson(response, 200, await savePrinterSettings(await parseBody(request)));
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/settings/import-legacy") {
      sendJson(response, 200, await importLegacySettings(await parseBody(request)));
      return;
    }
    if (request.method === "DELETE" && url.pathname === "/api/settings/printer") {
      const role = url.searchParams.get("role") ?? "receipt";
      sendJson(response, 200, await removePrinterConfiguration(role));
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/print") {
      const body = await parseBody(request);
      sendJson(response, 200, await submitReceipt(body.receipt, request, false, body.role ?? "receipt"));
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/test-print") {
      const body = await parseBody(request);
      sendJson(response, 200, await submitReceipt(buildTestReceipt(), request, true, body.role ?? "receipt"));
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/jobs") {
      const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit")) || 30));
      sendJson(response, 200, config.jobs.slice(-limit).reverse());
      return;
    }
    sendJson(response, 404, { error: "Printer service endpoint not found." });
  }

  function scheduleDeviceRefresh() {
    if (!config.settings.automaticDetection) return;
    if (refreshDebounce) clearTimeout(refreshDebounce);
    refreshDebounce = setTimeout(() => {
      refreshDebounce = undefined;
      void getInventory(true).catch((error) =>
        options.logger?.error?.("Windows printer refresh after device change failed:", error));
    }, 350);
    refreshDebounce.unref?.();
  }

  async function start() {
    await initialize();
    if (server) return server;
    server = http.createServer((request, response) => {
      void handle(request, response).catch((error) => {
        const status = Number.isInteger(error?.status) ? error.status : 500;
        if (status >= 500) options.logger?.error?.("Printer service request failed:", error);
        if (!response.headersSent) sendJson(response, status, {
          error: error instanceof Error ? error.message : "Printer service request failed.",
        });
        else response.destroy();
      });
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    if (process.platform === "win32" && options.deviceEvents !== false) {
      deviceMonitor = deviceMonitorFactory({ onChange: scheduleDeviceRefresh, logger: options.logger });
      deviceMonitor.start();
    }
    void getInventory(true).catch((error) => options.logger?.error?.("Initial Windows printer scan failed:", error));
    monitor = setInterval(() => {
      if (config.settings.automaticDetection) {
        void getInventory(true).catch((error) => options.logger?.error?.("Windows printer refresh failed:", error));
      }
    }, POLL_INTERVAL_MS);
    monitor.unref();
    return server;
  }

  async function close() {
    if (monitor) clearInterval(monitor);
    monitor = undefined;
    if (refreshDebounce) clearTimeout(refreshDebounce);
    refreshDebounce = undefined;
    deviceMonitor?.stop();
    deviceMonitor = undefined;
    if (!server) return;
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    server = undefined;
  }

  return {
    close,
    getDiscovery,
    getInventory,
    initialize,
    removePrinterConfiguration,
    savePrinterSettings,
    start,
    submitReceipt,
  };
}

if (require.main === module) {
  const service = createPrinterService({ logger: console });
  service.start().then(() => {
    console.info(`Smart POS Windows printer agent listening on 127.0.0.1:${PORT}.`);
    const stop = () => { void service.close().finally(() => process.exit(0)); };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  }).catch((error) => {
    console.error("Smart POS Windows printer agent failed to start:", error);
    process.exitCode = 1;
  });
}

module.exports = {
  createPrinterService,
  DEFAULT_SETTINGS,
  DISCOVERY_INTERVAL_MS,
  getDefaultConfigPath,
  isAllowedOrigin,
  isLoopbackRequest,
  resolvePrinterRename,
};
