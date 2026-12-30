export type SaleReceipt = {
  sale: {
    id: number;
    receiptNumber: string;
    subtotal: string;
    discount: string;
    tax: string;
    total: string;
    status: string;
    createdAt: string;
    cashier: string;
    customer: string | null;
    branch: string;
    cashReceived: string | null;
    changeDue: string;
  };
  business: { name: string; phone: string; address: string; logoUrl: string | null };
  items: Array<{
    id: number;
    productId?: number;
    sku: string;
    name: string;
    quantity: string;
    refunded?: string;
    refundedAmount?: string;
    unitPrice: string;
    taxRate?: string;
    lineTotal: string;
  }>;
  payments: Array<{ method: string; amount: string; status: string; reference: string | null }>;
};

export type PrinterRole = "receipt" | "invoice";
export type ReceiptPrinterIdentity = {
  key: "pnpdeviceid" | "hardwareid" | "deviceid" | "serialnumber" | "queue";
  value: string;
};

export type ReceiptPrinterSettings = {
  printerName: string;
  printerIdentity?: ReceiptPrinterIdentity;
  printerRoles: Record<PrinterRole, { printerName: string; printerIdentity?: ReceiptPrinterIdentity }>;
  paperWidthMm: 58 | 80;
  automaticDetection: boolean;
  automaticReceiptPrinting: boolean;
};

export type WindowsUsbPrinterDevice = {
  name: string;
  deviceId: string;
  class: string;
  status: string;
  manufacturer: string;
  hardwareIds: string[];
  compatibleIds: string[];
  pnpClass: string;
  service: string;
  problemCode: number | null;
};

export type WindowsPrinterQueue = {
  name: string;
  driverName: string;
  spoolerStatus: string;
  jobCount: number | null;
  manufacturer: string;
  portName: string;
  printerStatus: number | null;
  extendedPrinterStatus: number | null;
  detectedErrorState: number | null;
  workOffline: boolean | null;
  isDefault: boolean | null;
  pnpDeviceId: string;
  shared: boolean;
  shareName: string;
  computerName: string;
  spoolerType: string;
  jobs: Array<{ status: string; statusMask: number | null }>;
  connectionType: string;
  liveStatus: string;
  isConnected: boolean;
  canPrint: boolean;
  identity?: ReceiptPrinterIdentity;
  deviceIdentifier?: string;
};

export type WindowsPrinterDriver = {
  name: string;
  manufacturer: string;
  driverPath: string;
  platform: string;
  version: number | null;
};

export type WindowsPrinterInventory = {
  devices: WindowsUsbPrinterDevice[];
  queues: WindowsPrinterQueue[];
  drivers: WindowsPrinterDriver[];
  warnings: string[];
  sampledAt?: string;
};

export type WindowsPrinterChangeSnapshot = {
  printers: Array<{ name: string; status: number; isDefault: boolean }>;
  inventory: WindowsPrinterInventory;
};

export type ReceiptPrinterInfo = {
  name: string;
  type: "Thermal receipt printer" | "Windows printer";
  manufacturer: string;
  model: string;
  status: string;
  isConnected: boolean;
  canPrint: boolean;
  isDefault: boolean | null;
  connectionType: string;
  ipAddress: string;
  driverName: string;
  portName: string;
  deviceIdentifier: string;
  pnpDeviceId: string;
  hardwareIds: string[];
  identity?: ReceiptPrinterIdentity;
  lastDetectedAt: string | null;
  roles: PrinterRole[];
};

export type ReceiptPrinterDiscovery = {
  printers: ReceiptPrinterInfo[];
  defaultPrinterName: string;
  selectedPrinterName: string;
  inventory: WindowsPrinterInventory;
  settings: ReceiptPrinterSettings;
  sampledAt: string;
  isScanning: boolean;
  lastScanError: string;
  role: PrinterRole;
};

export type LocalPrinterJob = {
  id: string;
  idempotencyKey: string;
  saleId: number | null;
  receiptNumber: string;
  printerName: string;
  role: PrinterRole;
  status: "submitting" | "submitted" | "failed";
  submittedAt: string | null;
  createdAt: string;
  error: string | null;
  spoolerJobId: number | null;
};

type ServiceOptions = {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
  idempotencyKey?: string;
};

const serviceBaseUrl = "http://127.0.0.1:17640";
const serviceTokenStorageKey = "smartpos.localPrinterAgentToken";
const legacySettingsMigrationKey = "smartpos.localPrinterAgentSettingsMigrated";
const thermalPrinterName = /thermal|receipt|pos|80\s?mm|xprinter|xp[-\s]?\d+|bixolon|epson\s?tm|star\s?tsp|citizen\s?ct|esc\/?pos/i;
const defaultPrinterSettings: ReceiptPrinterSettings = {
  printerName: "",
  printerRoles: { receipt: { printerName: "" }, invoice: { printerName: "" } },
  paperWidthMm: 80,
  automaticDetection: true,
  automaticReceiptPrinting: true,
};
const discoveryPromises = new Map<PrinterRole, Promise<ReceiptPrinterDiscovery>>();
let legacySettingsMigrationPromise: Promise<void> | undefined;
let serviceSessionPromise: Promise<string> | undefined;

function getServiceToken(): string {
  return typeof window === "undefined"
    ? ""
    : window.localStorage.getItem(serviceTokenStorageKey)?.trim() ?? "";
}

function setServiceToken(token: string): void {
  window.localStorage.setItem(serviceTokenStorageKey, token);
}

async function createServiceSession(): Promise<string> {
  if (!serviceSessionPromise) {
    serviceSessionPromise = (async () => {
      let response: Response;
      try {
        response = await fetch(`${serviceBaseUrl}/session`, {
          mode: "cors",
          cache: "no-store",
        });
      } catch (error) {
        const detail = error instanceof Error ? ` ${error.message}` : "";
        throw new Error(`The local Windows printer agent is unavailable.${detail}`);
      }
      let result: unknown;
      try {
        result = await response.json();
      } catch {
        throw new Error(`The local printer agent returned an invalid response (HTTP ${response.status}).`);
      }
      if (!response.ok) {
        const message = result && typeof result === "object" && "error" in result
          && typeof result.error === "string"
          ? result.error
          : `Printer agent authorization failed (HTTP ${response.status}).`;
        throw new Error(message);
      }
      if (!result || typeof result !== "object" || !("token" in result)
        || typeof result.token !== "string" || result.token.length < 32) {
        throw new Error("The printer agent returned an invalid local authorization token.");
      }
      setServiceToken(result.token);
      return result.token;
    })().finally(() => { serviceSessionPromise = undefined; });
  }
  return serviceSessionPromise;
}

function normalizeSettings(settings: Partial<ReceiptPrinterSettings> | undefined): ReceiptPrinterSettings {
  const value = settings ?? {};
  const roles = value.printerRoles;
  const normalizeIdentity = (identity: ReceiptPrinterIdentity | undefined) => {
    if (!identity || !["pnpdeviceid", "hardwareid", "deviceid", "serialnumber", "queue"].includes(identity.key)
      || typeof identity.value !== "string" || !identity.value.trim()) return undefined;
    return { key: identity.key, value: identity.value.trim().toLowerCase() };
  };
  const printerIdentity = normalizeIdentity(value.printerIdentity);
  const receiptIdentity = normalizeIdentity(roles?.receipt?.printerIdentity) ?? printerIdentity;
  const invoiceIdentity = normalizeIdentity(roles?.invoice?.printerIdentity);
  return {
    printerName: typeof value.printerName === "string" ? value.printerName.trim() : "",
    ...(printerIdentity ? { printerIdentity } : {}),
    printerRoles: {
      receipt: {
        printerName: typeof roles?.receipt?.printerName === "string"
          ? roles.receipt.printerName.trim()
          : typeof value.printerName === "string" ? value.printerName.trim() : "",
        ...(receiptIdentity ? { printerIdentity: receiptIdentity } : {}),
      },
      invoice: {
        printerName: typeof roles?.invoice?.printerName === "string" ? roles.invoice.printerName.trim() : "",
        ...(invoiceIdentity ? { printerIdentity: invoiceIdentity } : {}),
      },
    },
    paperWidthMm: value.paperWidthMm === 58 ? 58 : 80,
    automaticDetection: value.automaticDetection !== false,
    automaticReceiptPrinting: value.automaticReceiptPrinting !== false,
  };
}

async function requestAgent<T>(
  endpoint: string,
  options: ServiceOptions = {},
  retryUnauthorized = true,
): Promise<T> {
  const headers = new Headers();
  const token = getServiceToken() || await createServiceSession();
  headers.set("Authorization", `Bearer ${token}`);
  if (options.body !== undefined) headers.set("Content-Type", "application/json");
  if (options.idempotencyKey) headers.set("Idempotency-Key", options.idempotencyKey);

  let response: Response;
  try {
    response = await fetch(`${serviceBaseUrl}${endpoint}`, {
      method: options.method ?? "GET",
      headers,
      mode: "cors",
      cache: "no-store",
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch (error) {
    const detail = error instanceof Error ? ` ${error.message}` : "";
    throw new Error(`The local Windows printer agent is unavailable. Verify that it is installed and running.${detail}`);
  }

  let result: unknown;
  try {
    result = await response.json();
  } catch {
    throw new Error(`The local printer agent returned an invalid response (HTTP ${response.status}).`);
  }
  if (!response.ok) {
    if (response.status === 401) {
      window.localStorage.removeItem(serviceTokenStorageKey);
      if (retryUnauthorized) return requestAgent<T>(endpoint, options, false);
    }
    const message = result && typeof result === "object" && "error" in result
      && typeof result.error === "string"
      ? result.error
      : `Printer agent request failed (HTTP ${response.status}).`;
    throw new Error(message);
  }
  return result as T;
}

function getLegacySettings(): Partial<ReceiptPrinterSettings> | undefined {
  if (typeof window === "undefined") return undefined;
  if (window.smartPosDesktop) {
    return undefined;
  }
  const stored = window.localStorage.getItem("smartpos.printerSettings");
  if (stored) {
    const parsed: unknown = JSON.parse(stored);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Saved printer settings are invalid and could not be migrated.");
    }
    return parsed as Partial<ReceiptPrinterSettings>;
  }
  const printerName = window.localStorage.getItem("smartpos.receiptPrinter")?.trim() ?? "";
  return printerName ? { ...defaultPrinterSettings, printerName } : undefined;
}

async function migrateLegacySettings(): Promise<void> {
  if (typeof window === "undefined") return;
  if (window.localStorage.getItem(legacySettingsMigrationKey) === "true") return;
  if (!legacySettingsMigrationPromise) {
    legacySettingsMigrationPromise = (async () => {
      if (!getServiceToken()) await createServiceSession();
      const current = await requestAgent<ReceiptPrinterSettings>("/api/settings");
      let legacy = getLegacySettings();
      if (window.smartPosDesktop) {
        legacy = await window.smartPosDesktop.getPrinterSettings();
      }
      if (!current.printerName && legacy) {
        const settings = normalizeSettings(legacy);
        await requestAgent<ReceiptPrinterSettings>("/api/settings/import-legacy", {
          method: "POST",
          body: settings,
        });
      }
      window.localStorage.setItem(legacySettingsMigrationKey, "true");
    })().finally(() => { legacySettingsMigrationPromise = undefined; });
  }
  return legacySettingsMigrationPromise;
}

export function suggestReceiptPrinter(printers: string[]): string {
  return printers.find((printer) => thermalPrinterName.test(printer)) ?? "";
}

export async function getPrinterAgentStatus(): Promise<"connected" | "disconnected"> {
  try {
    const response = await fetch(`${serviceBaseUrl}/health`, { mode: "cors", cache: "no-store" });
    if (!response.ok) return "disconnected";
    const result: unknown = await response.json();
    return result && typeof result === "object" && "service" in result
      && result.service === "smart-pos-printer-agent" ? "connected" : "disconnected";
  } catch {
    return "disconnected";
  }
}

export async function getReceiptPrinterSettings(): Promise<ReceiptPrinterSettings> {
  await migrateLegacySettings();
  const settings = await requestAgent<ReceiptPrinterSettings>("/api/settings");
  if (!settings || typeof settings !== "object" || typeof settings.printerName !== "string") {
    throw new Error("The printer agent returned invalid saved settings.");
  }
  return normalizeSettings(settings);
}

export async function saveReceiptPrinterSettings(settings: ReceiptPrinterSettings): Promise<void> {
  await migrateLegacySettings();
  await requestAgent<ReceiptPrinterSettings>("/api/settings", { method: "PUT", body: normalizeSettings(settings) });
}

export async function getSavedReceiptPrinter(role: PrinterRole = "receipt"): Promise<string> {
  return (await getReceiptPrinterSettings()).printerRoles[role].printerName;
}

export async function saveReceiptPrinter(printerName: string, role: PrinterRole = "receipt"): Promise<void> {
  const selectedName = printerName.trim();
  if (!selectedName) throw new Error("Choose a printer before saving.");
  const latest = await refreshReceiptPrinterStatus(role);
  if (!latest.printers.some((printer) => printer.name === selectedName)) {
    throw new Error("The selected printer queue is no longer installed. Refresh and choose a current Windows queue.");
  }
  const settings = normalizeSettings(latest.settings);
  settings.printerRoles[role] = {
    printerName: selectedName,
    ...(latest.printers.find((printer) => printer.name === selectedName)?.identity
      ? { printerIdentity: latest.printers.find((printer) => printer.name === selectedName)!.identity }
      : {}),
  };
  if (role === "receipt") {
    settings.printerName = selectedName;
    settings.printerIdentity = settings.printerRoles.receipt.printerIdentity;
  }
  await saveReceiptPrinterSettings(settings);
}

export async function removeSavedPrinterConfiguration(role: PrinterRole): Promise<void> {
  await migrateLegacySettings();
  await requestAgent(`/api/settings/printer?role=${role}`, { method: "DELETE" });
}

export async function discoverReceiptPrinterStatus(role: PrinterRole = "receipt"): Promise<ReceiptPrinterDiscovery> {
  if (!discoveryPromises.has(role)) {
    const promise = migrateLegacySettings()
      .then(() => requestAgent<ReceiptPrinterDiscovery>(`/api/printers?role=${role}`))
      .then((result) => {
        if (!result || !Array.isArray(result.printers) || !result.inventory || !result.settings) {
          throw new Error("The printer agent returned an invalid discovery result.");
        }
        return result;
      })
      .finally(() => discoveryPromises.delete(role));
    discoveryPromises.set(role, promise);
  }
  return discoveryPromises.get(role)!;
}

export async function refreshReceiptPrinterStatus(role: PrinterRole = "receipt"): Promise<ReceiptPrinterDiscovery> {
  await migrateLegacySettings();
  return requestAgent<ReceiptPrinterDiscovery>("/api/printers/refresh", {
    method: "POST",
    body: { role },
  });
}

export async function getPrinterAgentJobs(): Promise<LocalPrinterJob[]> {
  await migrateLegacySettings();
  return requestAgent<LocalPrinterJob[]>("/api/jobs?limit=30");
}

async function buildLogoRaster(logoUrl: string | null, paperWidthMm: 58 | 80): Promise<{
  width: number;
  height: number;
  data: string;
} | undefined> {
  if (!logoUrl) return undefined;
  const url = new URL(logoUrl, window.location.origin);
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("The business logo uses an unsupported URL and was not sent to the printer.");
  }
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = url.href;
  try {
    await image.decode();
  } catch {
    throw new Error("The business logo could not be loaded for printing. Check the image URL and cross-origin permissions.");
  }
  const maxWidth = paperWidthMm === 80 ? 576 : 384;
  const maxHeight = 512;
  const scale = Math.min(maxWidth / image.naturalWidth, maxHeight / image.naturalHeight, 1);
  const width = Math.max(1, Math.floor(image.naturalWidth * scale));
  const height = Math.max(1, Math.floor(image.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("The business logo could not be prepared for thermal printing.");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height).data;
  const rowBytes = Math.ceil(width / 8);
  const bitmap = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const luminance = (pixels[offset] * 299 + pixels[offset + 1] * 587 + pixels[offset + 2] * 114) / 1000;
      if (luminance < 160) bitmap[y * rowBytes + Math.floor(x / 8)] |= 0x80 >> (x % 8);
    }
  }
  let binary = "";
  for (let offset = 0; offset < bitmap.length; offset += 0x8000) {
    binary += String.fromCharCode(...bitmap.subarray(offset, Math.min(offset + 0x8000, bitmap.length)));
  }
  return { width, height, data: btoa(binary) };
}

export async function print80mmReceipt(
  receipt: SaleReceipt,
  printerName: string,
  idempotencyKey = `sale:${receipt.sale.id}`,
): Promise<{ jobId: number; printerName: string; status: "submitted"; duplicate: boolean }> {
  const settings = await getReceiptPrinterSettings();
  if (settings.printerRoles.receipt.printerName !== printerName) {
    throw new Error("The receipt printer selection changed. Refresh printers and retry the saved receipt.");
  }
  const logoRaster = await buildLogoRaster(receipt.business.logoUrl, settings.paperWidthMm);
  const payload = logoRaster ? { ...receipt, logoRaster } : receipt;
  return requestAgent("/api/print", {
    method: "POST",
    body: { receipt: payload, role: "receipt" },
    idempotencyKey,
  });
}

export async function testReceiptPrinter(printerName: string, role: PrinterRole = "receipt"): Promise<void> {
  const settings = await getReceiptPrinterSettings();
  if (settings.printerRoles[role].printerName !== printerName) {
    throw new Error(`Select this printer as the ${role} printer before sending a test receipt.`);
  }
  await requestAgent("/api/test-print", { method: "POST", body: { role } });
}
