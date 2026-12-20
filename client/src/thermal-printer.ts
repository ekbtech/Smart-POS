import { api } from "./api";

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

const thermalPrinterName = /thermal|receipt|pos|80\s?mm|xprinter|xp[-\s]?\d+|bixolon|epson\s?tm|star\s?tsp|citizen\s?ct|esc\/?pos/i;
type QzTrayApi = typeof import("qz-tray").default;
let qzApiPromise: Promise<QzTrayApi> | undefined;
let qzConnectionPromise: Promise<QzTrayApi> | undefined;
let securityConfigured = false;
let qzConnectionClosed = false;
let qzCloseCallbackConfigured = false;
let printerDiscoveryPromise: Promise<ReceiptPrinterDiscovery> | undefined;
let qzPrinterDetailsFingerprint: string | undefined;
let qzPrinterDetailsCache: QzPrinterDetails[] | undefined;
const qzConnectionListeners = new Set<(connected: boolean) => void>();

export type ReceiptPrinterInfo = {
  name: string;
  type: "Thermal receipt printer" | "System printer";
  status: string;
  isConnected: boolean;
  isDefault: boolean;
};

export type ReceiptPrinterDiscovery = {
  printers: ReceiptPrinterInfo[];
  defaultPrinterName: string;
  selectedPrinterName: string;
};

export type ReceiptPrinterSettings = {
  printerName: string;
  printerIdentity?: ReceiptPrinterIdentity;
  paperWidthMm: 58 | 80;
  automaticDetection: boolean;
  automaticReceiptPrinting: boolean;
};

export type ReceiptPrinterIdentity = {
  key: "pnpdeviceid" | "hardwareid" | "deviceid" | "serialnumber" | "portname" | "port";
  value: string;
};

export type WindowsUsbPrinterDevice = {
  name: string;
  deviceId: string;
  class: string;
  status: string;
  manufacturer: string;
  hardwareIds: string[];
  problemCode: number | null;
};

export type WindowsPrinterQueue = {
  name: string;
  driverName: string;
  portName: string;
  printerStatus: number | null;
  extendedPrinterStatus: number | null;
  detectedErrorState: number | null;
  workOffline: boolean;
  isDefault: boolean;
  pnpDeviceId: string;
  jobs: Array<{ status: string; statusMask: number | null }>;
  connectionType?: string;
  liveStatus?: string;
  isConnected?: boolean;
};

export type WindowsPrinterDriver = {
  name: string;
  driverPath: string;
  platform: string;
  version: number | null;
};

export type WindowsPrinterInventory = {
  devices: WindowsUsbPrinterDevice[];
  queues: WindowsPrinterQueue[];
  drivers: WindowsPrinterDriver[];
  sampledAt?: string;
};

export type WindowsPrinterChangeSnapshot = {
  printers: OsPrinter[];
  inventory: WindowsPrinterInventory;
};

const defaultPrinterSettings: ReceiptPrinterSettings = {
  printerName: "",
  paperWidthMm: 80,
  automaticDetection: true,
  automaticReceiptPrinting: true,
};

type OsPrinter = { name: string; status: number; isDefault: boolean };

function configureSecurity(qz: QzTrayApi): void {
  if (securityConfigured) return;
  qz.security.setCertificatePromise((resolve, reject) => {
    void api.get<string>("/pos/printing/qz/certificate", { responseType: "text" })
      .then(({ data }) => {
        const certificate = data.trim();
        if (!certificate.startsWith("-----BEGIN CERTIFICATE-----")
          || !certificate.includes("-----END CERTIFICATE-----")) {
          throw new Error("The QZ Tray signing certificate is missing or malformed. Check the server certificate configuration.");
        }
        resolve(certificate);
      })
      .catch(reject);
  }, { rejectOnFailure: true });
  qz.security.setSignatureAlgorithm("SHA512");
  qz.security.setSignaturePromise((request) => (resolve, reject) => {
    void api.post<{ signature: string }>("/pos/printing/qz/signature", { request })
      .then(({ data }) => {
        const signature = data.signature.trim();
        if (!signature || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(signature)) {
          throw new Error("The QZ Tray signing service returned an invalid signature.");
        }
        resolve(signature);
      })
      .catch(reject);
  });
  securityConfigured = true;
}

async function getConnectedQz(): Promise<QzTrayApi> {
  if (typeof window === "undefined") throw new Error("Receipt printing is only available in the cashier browser.");
  if (!qzApiPromise) {
    qzApiPromise = import("qz-tray").then(({ default: qz }) => {
      if (!qz) throw new Error("QZ Tray could not be loaded. Reload the POS and try again.");
      return qz;
    });
  }
  const qz = await qzApiPromise;
  configureSecurity(qz);
  if (!qzCloseCallbackConfigured) {
    qz.websocket.setClosedCallbacks(() => {
      qzConnectionClosed = true;
      qzPrinterDetailsFingerprint = undefined;
      qzPrinterDetailsCache = undefined;
      qzConnectionListeners.forEach((listener) => listener(false));
    });
    qzCloseCallbackConfigured = true;
  }
  if (qz.websocket.isActive() && !qzConnectionClosed) return qz;
  if (!qzConnectionPromise) {
    qzConnectionPromise = qz.websocket.connect({ retries: 2, delay: 1 })
      .then(() => {
        qzConnectionClosed = false;
        qzConnectionListeners.forEach((listener) => listener(true));
        return qz;
      })
      .finally(() => { qzConnectionPromise = undefined; });
  }
  return qzConnectionPromise;
}

export function onQzTrayConnectionChange(listener: (connected: boolean) => void): () => void {
  qzConnectionListeners.add(listener);
  return () => qzConnectionListeners.delete(listener);
}

async function discoverReceiptPrinters(): Promise<string[]> {
  const qz = await getConnectedQz();
  return qz.printers.find();
}

type QzPrinterDetails = Record<string, unknown>;

const printerIdentityKeys: ReceiptPrinterIdentity["key"][] = [
  "pnpdeviceid",
  "hardwareid",
  "deviceid",
  "serialnumber",
  "portname",
  "port",
];

function normalizePrinterIdentity(value: unknown): ReceiptPrinterIdentity | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const identity = value as Partial<ReceiptPrinterIdentity>;
  if (typeof identity.key !== "string" || !printerIdentityKeys.includes(identity.key as ReceiptPrinterIdentity["key"])
    || typeof identity.value !== "string" || !identity.value.trim()) return undefined;
  return { key: identity.key as ReceiptPrinterIdentity["key"], value: identity.value.trim().toLowerCase() };
}

function getQzPrinterName(details: QzPrinterDetails): string {
  const fields = new Map(Object.entries(details).map(([key, value]) => [key.toLowerCase(), value]));
  for (const key of ["name", "printerName", "queueName", "printer"]) {
    const value = fields.get(key.toLowerCase());
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function getQzPrinterIdentity(details: QzPrinterDetails): ReceiptPrinterIdentity | undefined {
  const fields: Record<ReceiptPrinterIdentity["key"], string[]> = {
    pnpdeviceid: ["pnpDeviceId", "pnpDeviceID"],
    hardwareid: ["hardwareId", "hardwareID", "hardwareIds"],
    deviceid: ["deviceId", "deviceID"],
    serialnumber: ["serialNumber", "serial"],
    portname: ["portName"],
    port: ["port"],
  };
  const detailFields = new Map(Object.entries(details).map(([key, value]) => [key.toLowerCase(), value]));
  for (const identityKey of printerIdentityKeys) {
    for (const field of fields[identityKey]) {
      const value = detailFields.get(field.toLowerCase());
      if (typeof value === "string" && value.trim()) {
        return { key: identityKey, value: value.trim().toLowerCase() };
      }
      if (Array.isArray(value)) {
        const firstValue = value.find((entry): entry is string => typeof entry === "string" && Boolean(entry.trim()));
        if (firstValue) return { key: identityKey, value: firstValue.trim().toLowerCase() };
      }
    }
  }
  return undefined;
}

function identitiesMatch(left: ReceiptPrinterIdentity | undefined, right: ReceiptPrinterIdentity | undefined): boolean {
  return Boolean(left && right && left.key === right.key && left.value === right.value);
}

async function getQzPrinterDetails(printerNames?: string[]): Promise<QzPrinterDetails[]> {
  const fingerprint = printerNames ? [...printerNames].sort().join("\0") : undefined;
  if (fingerprint !== undefined && fingerprint === qzPrinterDetailsFingerprint && qzPrinterDetailsCache) {
    return qzPrinterDetailsCache;
  }
  const qz = await getConnectedQz();
  const result: unknown = await qz.printers.details();
  if (Array.isArray(result)) {
    const details = result.filter((item): item is QzPrinterDetails =>
      Boolean(item) && typeof item === "object" && !Array.isArray(item));
    if (fingerprint !== undefined) {
      qzPrinterDetailsFingerprint = fingerprint;
      qzPrinterDetailsCache = details;
    }
    return details;
  }
  if (result && typeof result === "object") {
    const record = result as QzPrinterDetails;
    const details = getQzPrinterName(record)
      ? [record]
      : Object.entries(record).flatMap(([name, item]) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const details = item as QzPrinterDetails;
      return [{ ...details, ...(getQzPrinterName(details) ? {} : { name }) }];
    });
    if (fingerprint !== undefined) {
      qzPrinterDetailsFingerprint = fingerprint;
      qzPrinterDetailsCache = details;
    }
    return details;
  }
  if (fingerprint !== undefined) {
    qzPrinterDetailsFingerprint = fingerprint;
    qzPrinterDetailsCache = [];
  }
  return [];
}

async function updateSavedPrinterIdentity(
  printerName: string,
  settings: ReceiptPrinterSettings,
  qzDetails: QzPrinterDetails[],
): Promise<ReceiptPrinterSettings> {
  const matchingDetails = qzDetails.filter((details) =>
    getQzPrinterName(details).toLowerCase() === printerName.toLowerCase());
  if (matchingDetails.length !== 1) return settings;
  const identity = getQzPrinterIdentity(matchingDetails[0]);
  if (!identity || identitiesMatch(identity, settings.printerIdentity)) return settings;
  const updated = { ...settings, printerIdentity: identity };
  await saveReceiptPrinterSettings(updated);
  return updated;
}

async function resolveRenamedPrinter(
  printerNames: string[],
  settings: ReceiptPrinterSettings,
  qzDetails: QzPrinterDetails[],
): Promise<ReceiptPrinterSettings> {
  const identity = normalizePrinterIdentity(settings.printerIdentity);
  if (!settings.printerName || !identity || printerNames.includes(settings.printerName)) return settings;
  const currentNames = new Map(printerNames.map((name) => [name.toLowerCase(), name]));
  const matches = qzDetails.flatMap((details) => {
    const currentName = currentNames.get(getQzPrinterName(details).toLowerCase());
    return currentName && identitiesMatch(getQzPrinterIdentity(details), identity)
      ? [{ details, currentName }]
      : [];
  });
  if (matches.length !== 1) return settings;
  const printerName = matches[0].currentName;
  const updated = { ...settings, printerName };
  await saveReceiptPrinterSettings(updated);
  return updated;
}

export function suggestReceiptPrinter(printers: string[]): string {
  return printers.find((printer) => thermalPrinterName.test(printer)) ?? "";
}

function getLocalStoragePrinter(): string {
  return typeof window === "undefined" ? "" : window.localStorage.getItem("smartpos.receiptPrinter")?.trim() ?? "";
}

export async function getReceiptPrinterSettings(): Promise<ReceiptPrinterSettings> {
  if (typeof window === "undefined") return { ...defaultPrinterSettings };
  if (window.smartPosDesktop) return window.smartPosDesktop.getPrinterSettings();
  const stored = window.localStorage.getItem("smartpos.printerSettings");
  if (!stored) return { ...defaultPrinterSettings, printerName: getLocalStoragePrinter() };
  const parsed: unknown = JSON.parse(stored);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Saved printer settings are invalid. Reconfigure the receipt printer in Settings.");
  }
  const value = parsed as Partial<ReceiptPrinterSettings>;
  const printerIdentity = value.printerIdentity === undefined
    ? undefined
    : normalizePrinterIdentity(value.printerIdentity);
  if (value.printerIdentity !== undefined && !printerIdentity) {
    throw new Error("Saved printer identity is invalid. Reconfigure the receipt printer in Settings.");
  }
  return {
    printerName: typeof value.printerName === "string" ? value.printerName.trim() : getLocalStoragePrinter(),
    ...(printerIdentity ? { printerIdentity } : {}),
    paperWidthMm: value.paperWidthMm === 58 ? 58 : 80,
    automaticDetection: value.automaticDetection !== false,
    automaticReceiptPrinting: value.automaticReceiptPrinting !== false,
  };
}

export async function saveReceiptPrinterSettings(settings: ReceiptPrinterSettings): Promise<void> {
  if (window.smartPosDesktop) {
    await window.smartPosDesktop.setPrinterSettings(settings);
    return;
  }
  window.localStorage.setItem("smartpos.printerSettings", JSON.stringify(settings));
  if (settings.printerName) window.localStorage.setItem("smartpos.receiptPrinter", settings.printerName);
}

export async function getSavedReceiptPrinter(): Promise<string> {
  const { printerName } = await getReceiptPrinterSettings();
  if (printerName) return printerName;
  const migratedPreference = getLocalStoragePrinter();
  if (migratedPreference && window.smartPosDesktop) {
    await window.smartPosDesktop.setPrinterPreference(migratedPreference);
  }
  return migratedPreference;
}

export async function saveReceiptPrinter(printerName: string): Promise<void> {
  const normalizedName = printerName.trim();
  if (!normalizedName) throw new Error("Choose a printer before saving.");
  let settings = await getReceiptPrinterSettings();
  let printerIdentity: ReceiptPrinterIdentity | undefined;
  if (!window.smartPosDesktop) {
    const printers = await discoverReceiptPrinters();
    if (!printers.includes(normalizedName)) {
      throw new Error("The selected printer is no longer available in QZ Tray. Refresh the printer list and choose a current queue.");
    }
    const details = await getQzPrinterDetails();
    const matchingDetails = details.filter((item) =>
      getQzPrinterName(item).toLowerCase() === normalizedName.toLowerCase());
    if (matchingDetails.length === 1) printerIdentity = getQzPrinterIdentity(matchingDetails[0]);
  }
  settings = { ...settings, printerName: normalizedName };
  if (printerIdentity) settings.printerIdentity = printerIdentity;
  else delete settings.printerIdentity;
  await saveReceiptPrinterSettings(settings);
}

function getPrinterStatus(status: number): { label: string; isConnected: boolean } {
  const issueFlags = 1 | 2 | 8 | 16 | 64 | 128 | 4096 | 262144 | 1048576 | 4194304;
  if (status === 0) return { label: "Ready", isConnected: true };
  if (status & issueFlags) return { label: `Needs attention (${status})`, isConnected: false };
  return { label: `Status ${status}`, isConnected: true };
}

async function getOsPrinters(): Promise<OsPrinter[]> {
  if (!window.smartPosDesktop) return [];
  return window.smartPosDesktop.listPrinters();
}

export async function discoverReceiptPrinterStatus(
  options: { includeQzDiscovery?: boolean } = {},
): Promise<ReceiptPrinterDiscovery> {
  if (!printerDiscoveryPromise) {
    printerDiscoveryPromise = discoverReceiptPrinterStatusOnce(options)
      .finally(() => { printerDiscoveryPromise = undefined; });
  }
  return printerDiscoveryPromise;
}

async function discoverReceiptPrinterStatusOnce(
  options: { includeQzDiscovery?: boolean },
): Promise<ReceiptPrinterDiscovery> {
  const osPrinters = await getOsPrinters();
  const includeQzDiscovery = options.includeQzDiscovery ?? !window.smartPosDesktop;
  const qzPrinters = includeQzDiscovery ? await discoverReceiptPrinters() : [];
  let settings = await getReceiptPrinterSettings();
  if (includeQzDiscovery && settings.printerName) {
    let details: QzPrinterDetails[] = [];
    if (settings.printerIdentity && !qzPrinters.includes(settings.printerName)) {
      if (qzPrinters.length) details = await getQzPrinterDetails(qzPrinters);
      settings = await resolveRenamedPrinter(qzPrinters, settings, details);
    } else if (!settings.printerIdentity && qzPrinters.includes(settings.printerName)) {
      details = await getQzPrinterDetails(qzPrinters);
      settings = await updateSavedPrinterIdentity(settings.printerName, settings, details);
    }
  }
  const osByName = new Map(osPrinters.map((printer) => [printer.name, printer]));
  const osDefault = osPrinters.find((printer) => printer.isDefault)?.name;
  let defaultPrinterName = osDefault ?? "";
  if (!osDefault && includeQzDiscovery) {
    try {
      const qz = await getConnectedQz();
      defaultPrinterName = await qz.printers.getDefault();
    } catch {
      defaultPrinterName = "";
    }
  }
  const printers = [...new Set([...osPrinters.map(({ name }) => name), ...qzPrinters])].map((name): ReceiptPrinterInfo => {
    const osPrinter = osByName.get(name);
    const { label, isConnected } = osPrinter ? getPrinterStatus(osPrinter.status) : {
      label: "Connected",
      isConnected: true,
    };
    return {
      name,
      type: thermalPrinterName.test(name) ? "Thermal receipt printer" : "System printer",
      status: label,
      isConnected,
      isDefault: name === defaultPrinterName || Boolean(osPrinter?.isDefault),
    };
  });

  const savedPrinterName = settings.printerName || await getSavedReceiptPrinter();
  if (savedPrinterName && !printers.some((printer) => printer.name === savedPrinterName)) {
    printers.push({
      name: savedPrinterName,
      type: thermalPrinterName.test(savedPrinterName) ? "Thermal receipt printer" : "System printer",
      status: "Disconnected",
      isConnected: false,
      isDefault: false,
    });
  }
  let selectedPrinterName = savedPrinterName;
  if (!selectedPrinterName) {
    const thermalDefault = printers.find((printer) => printer.isDefault
      && printer.type === "Thermal receipt printer" && printer.isConnected);
    const availableThermal = printers.find((printer) => printer.type === "Thermal receipt printer" && printer.isConnected);
    const availableDefault = printers.find((printer) => printer.isDefault && printer.isConnected);
    selectedPrinterName = thermalDefault?.name ?? availableThermal?.name ?? availableDefault?.name
      ?? printers.find((printer) => printer.isConnected)?.name ?? "";
    if (selectedPrinterName) await saveReceiptPrinter(selectedPrinterName);
  }
  return { printers, defaultPrinterName, selectedPrinterName };
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]!);
}

const receiptMoney = (value: string | number) => new Intl.NumberFormat("en-KE", {
  style: "currency",
  currency: "KES",
  maximumFractionDigits: 2,
}).format(Number(value));

export function build80mmReceiptHtml(receipt: SaleReceipt, paperWidthMm: 58 | 80 = 80): string {
  const completedPayments = receipt.payments.filter((payment) => payment.status === "completed");
  const amountPaid = completedPayments.reduce((total, payment) => total + Number(payment.amount), 0);
  const change = Number(receipt.sale.changeDue);
  const imageUrl = receipt.business.logoUrl
    && URL.canParse(receipt.business.logoUrl, window.location.origin)
    ? new URL(receipt.business.logoUrl, window.location.origin)
    : null;
  const logo = imageUrl && ["http:", "https:"].includes(imageUrl.protocol)
    ? `<img class="logo" src="${escapeHtml(imageUrl.href)}" alt="">`
    : "";
  const items = receipt.items.map((item) => `
    <tr>
      <td class="item-name">${escapeHtml(item.name)}</td>
      <td class="number">${escapeHtml(Number(item.quantity).toLocaleString("en-KE"))}</td>
      <td class="number">${escapeHtml(receiptMoney(item.lineTotal))}</td>
    </tr>
    <tr class="item-detail"><td colspan="3">${escapeHtml(receiptMoney(item.unitPrice))} each</td></tr>`).join("");
  const payments = completedPayments.map((payment) => `
    <div class="row"><span>${escapeHtml(payment.method.replaceAll("_", " ").toUpperCase())}</span><strong>${escapeHtml(receiptMoney(payment.amount))}</strong></div>`).join("");
  const cashReceived = receipt.sale.cashReceived === null
    ? ""
    : `<div class="row"><span>Cash received</span><strong>${escapeHtml(receiptMoney(receipt.sale.cashReceived))}</strong></div>`;

  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
@page { size: ${paperWidthMm}mm auto; margin: 0; }
* { box-sizing: border-box; }
html, body { width: ${paperWidthMm}mm; margin: 0; padding: 0; color: #000; background: #fff; }
body { font: 10px Arial, sans-serif; }
main { width: ${paperWidthMm - 6}mm; margin: 0 auto; padding: 3mm 0 4mm; }
header { text-align: center; padding-bottom: 3mm; border-bottom: 1px dashed #000; }
.logo { display: block; max-width: 24mm; max-height: 16mm; object-fit: contain; margin: 0 auto 2mm; }
h1 { margin: 0 0 1mm; font-size: 15px; }
header p { margin: 1mm 0 0; font-size: 9px; }
.meta { padding: 2.5mm 0; border-bottom: 1px dashed #000; }
.row { display: flex; justify-content: space-between; gap: 2mm; margin: 1mm 0; }
.row span { min-width: 0; }
table { width: 100%; border-collapse: collapse; margin: 2.5mm 0; }
th { padding: 1mm 0; border-bottom: 1px solid #000; text-align: left; }
th.number, td.number { text-align: right; white-space: nowrap; }
.item-name { overflow-wrap: anywhere; }
.item-detail td { padding: 0 0 1.5mm; color: #333; font-size: 8px; }
.totals { padding: 2mm 0; border-top: 1px dashed #000; border-bottom: 1px dashed #000; }
.grand-total { margin-top: 2mm; padding-top: 2mm; border-top: 1px solid #000; font-size: 13px; font-weight: bold; }
.payment { padding: 2mm 0; }
.thanks { margin-top: 2mm; padding-top: 2mm; border-top: 1px dashed #000; text-align: center; font-weight: bold; }
</style></head><body><main>
<header>${logo}<h1>${escapeHtml(receipt.business.name)}</h1>
<p>${escapeHtml(receipt.business.address)}</p><p>${escapeHtml(receipt.business.phone)}</p></header>
<section class="meta">
<div class="row"><span>Receipt</span><strong>${escapeHtml(receipt.sale.receiptNumber)}</strong></div>
<div class="row"><span>Date</span><strong>${escapeHtml(new Date(receipt.sale.createdAt).toLocaleString("en-KE"))}</strong></div>
<div class="row"><span>Cashier</span><strong>${escapeHtml(receipt.sale.cashier)}</strong></div>
${receipt.sale.customer ? `<div class="row"><span>Customer</span><strong>${escapeHtml(receipt.sale.customer)}</strong></div>` : ""}
</section>
<table><thead><tr><th>Item</th><th class="number">Qty</th><th class="number">Total</th></tr></thead><tbody>${items}</tbody></table>
<section class="totals">
<div class="row"><span>Subtotal</span><strong>${escapeHtml(receiptMoney(receipt.sale.subtotal))}</strong></div>
<div class="row"><span>Discount</span><strong>-${escapeHtml(receiptMoney(receipt.sale.discount))}</strong></div>
<div class="row"><span>Tax / VAT</span><strong>${escapeHtml(receiptMoney(receipt.sale.tax))}</strong></div>
<div class="row grand-total"><span>Grand total</span><strong>${escapeHtml(receiptMoney(receipt.sale.total))}</strong></div>
</section>
<section class="payment">${payments}
<div class="row"><span>Amount paid</span><strong>${escapeHtml(receiptMoney(amountPaid))}</strong></div>
${cashReceived}
<div class="row"><span>${change > 0 ? "Change" : "Balance"}</span><strong>${escapeHtml(receiptMoney(change))}</strong></div>
</section>
<footer class="thanks">Thank you for shopping with us!</footer>
</main></body></html>`;
}

function getReceiptPaperHeightMm(receipt: SaleReceipt, paperWidthMm: 58 | 80): number {
  const charactersPerLine = paperWidthMm === 58 ? 30 : 44;
  const linesFor = (value: string | null | undefined) => Math.max(1, Math.ceil((value ?? "").length / charactersPerLine));
  const headerLines = linesFor(receipt.business.name) + linesFor(receipt.business.address) + linesFor(receipt.business.phone);
  const metadataLines = 3 + Number(Boolean(receipt.sale.customer));
  const itemLines = receipt.items.reduce((total, item) => total + linesFor(item.name), 0);
  const paymentLines = receipt.payments.filter((payment) => payment.status === "completed").length;
  const cashLine = Number(receipt.sale.cashReceived !== null);
  const height = 68 + headerLines * 4 + metadataLines * 4 + receipt.items.length * 4
    + itemLines * 3.5 + 16 + (paymentLines + cashLine + 2) * 4 + 8;
  return Math.ceil(height);
}

export async function print80mmReceipt(receipt: SaleReceipt, printerName: string): Promise<void> {
  const qz = await getConnectedQz();
  const printers = await qz.printers.find();
  let printer = printerName.trim();
  const savedSettings = await getReceiptPrinterSettings();
  if (!printers.includes(printer) && savedSettings.printerName === printer && savedSettings.printerIdentity) {
    const details = printers.length ? await getQzPrinterDetails(printers) : [];
    const updatedSettings = await resolveRenamedPrinter(printers, savedSettings, details);
    if (updatedSettings.printerName !== printer) printer = updatedSettings.printerName;
  }
  if (!printer || !printers.includes(printer)) {
    throw new Error(`The selected receipt printer "${printer || "unknown"}" is not in QZ Tray's current queue list. Refresh printers and select a currently available queue.`);
  }
  const { paperWidthMm } = savedSettings;
  const paperHeightMm = getReceiptPaperHeightMm(receipt, paperWidthMm);
  const config = qz.configs.create(printer, {
    margins: 0,
    orientation: "portrait",
    scaleContent: false,
    colorType: "blackwhite",
    units: "mm",
    size: { width: paperWidthMm, height: paperHeightMm, custom: true },
  });
  await qz.print(config, [{
    type: "pixel",
    format: "html",
    flavor: "plain",
    data: build80mmReceiptHtml(receipt, paperWidthMm),
    options: { pageWidth: paperWidthMm, pageHeight: paperHeightMm },
  }]);
}

export async function testReceiptPrinter(printerName: string): Promise<void> {
  const now = new Date().toISOString();
  await print80mmReceipt({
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
  }, printerName);
}
