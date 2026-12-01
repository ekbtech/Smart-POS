import { EventEmitter } from "node:events";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { Decimal } from "decimal.js";
import { z } from "zod";
import type { RowDataPacket } from "mysql2/promise";
import { pool, withTransaction } from "./db.js";
import type { AuthUser } from "./auth.js";
import { HttpError } from "./errors.js";
import {
  allocateSaleBatches, calculateSaleAmounts, createSale, saleSchema,
  type SaleInput, type VerifiedMpesaPayment,
} from "./sales.js";

type MpesaStatus = "created" | "requesting" | "pending" | "verifying" | "paid_pending_confirmation" | "confirming" | "succeeded" | "failed" | "unknown" | "cancelled";
type MpesaConfig = {
  environment: "sandbox" | "production";
  consumerKey: string;
  consumerSecret: string;
  shortcode: string;
  passkey: string;
  callbackUrl: string;
  transactionType: string;
  baseUrl: string;
};
type C2bConfig = {
  environment: "sandbox" | "production";
  consumerKey: string;
  consumerSecret: string;
  callbackToken: string;
  shortcode: string;
  paymentType: "paybill" | "till";
  validationUrl: string;
  confirmationUrl: string;
  baseUrl: string;
};
type IntentRow = RowDataPacket & {
  id: string;
  branch_id: number;
  cashier_id: number;
  shift_id: number;
  idempotency_key: string;
  status: MpesaStatus;
  payment_method: "stk_push" | "c2b_direct";
  phone: string;
  account_reference: string | null;
  description: string;
  amount: string;
  sale_input: string | PaymentIntentInput;
  price_snapshots: string | Array<VerifiedMpesaPayment["priceSnapshots"][number]>;
  reservations: string | VerifiedMpesaPayment["reservations"];
  merchant_request_id: string | null;
  checkout_request_id: string | null;
  mpesa_receipt_number: string | null;
  sale_id: number | null;
  confirmed_by: number | null;
  confirmed_at: Date | null;
  error_message: string | null;
  last_checked_at: Date | null;
  updated_at: Date;
};
type PaymentIntentInput = {
  customerId?: number | null;
  items: Array<{ productId: number; quantity: string }>;
  discount: string;
};
type CallbackMetadataItem = { Name: string; Value?: string | number };
type StkCallback = {
  MerchantRequestID: string;
  CheckoutRequestID: string;
  ResultCode: string | number;
  ResultDesc?: string;
  CallbackMetadata?: { Item: CallbackMetadataItem[] };
};
type C2bCallback = {
  TransID: string;
  TransTime?: string;
  TransAmount: string | number;
  BusinessShortCode: string | number;
  BillRefNumber?: string;
  MSISDN?: string | number;
};
type PaymentReservation = VerifiedMpesaPayment["reservations"][number];

const money = z.string().regex(/^\d{1,10}(\.\d{1,2})?$/);
const paymentIntentSchema = z.object({
  paymentMethod: z.enum(["stk_push", "c2b_direct"]).default("stk_push"),
  customerId: z.number().int().positive().nullable().optional(),
  items: z.array(z.object({
    productId: z.number().int().positive(),
    quantity: z.string().regex(/^\d{1,9}(\.\d{1,3})?$/).refine((value) => new Decimal(value).greaterThan(0)),
  }).strict()).min(1).max(100),
  discount: money.default("0"),
  phone: z.string().trim().regex(/^(?:07\d{8}|2547\d{8})$/, "Enter a Kenyan mobile number as 07XXXXXXXX or 2547XXXXXXXX.").optional(),
  description: z.string().trim().min(1).max(13),
}).strict().superRefine((input, context) => {
  if (!input.phone) {
    context.addIssue({
      code: "custom",
      path: ["phone"],
      message: input.paymentMethod === "stk_push"
        ? "A customer phone number is required for STK Push."
        : "A customer phone number is required to safely match the direct payment.",
    });
  }
  if (new Set(input.items.map((item) => item.productId)).size !== input.items.length) {
    context.addIssue({ code: "custom", path: ["items"], message: "Combine duplicate products into one cart line." });
  }
});
export const mpesaPaymentRequestSchema = paymentIntentSchema;
export const mpesaCallbackSchema = z.object({
  Body: z.object({
    stkCallback: z.object({
      MerchantRequestID: z.string().min(1).max(100),
      CheckoutRequestID: z.string().min(1).max(100),
      ResultCode: z.union([z.number().int(), z.string().regex(/^\d{1,5}$/)]),
      ResultDesc: z.string().max(255).optional(),
      CallbackMetadata: z.object({
        Item: z.array(z.object({
          Name: z.string().max(64),
          Value: z.union([z.string().max(255), z.number()]).optional(),
        }).passthrough()).max(32),
      }).optional(),
    }).passthrough(),
  }).passthrough(),
}).passthrough();
const c2bCallbackFieldsSchema = z.object({
  TransID: z.string().trim().min(1).max(32).regex(/^[A-Za-z0-9]+$/),
  TransTime: z.string().regex(/^\d{14}$/).optional(),
  TransAmount: z.union([money, z.number().finite().positive()]),
  BusinessShortCode: z.union([z.string().trim().min(1).max(20), z.number().int().positive()]),
  BillRefNumber: z.string().trim().max(32).optional(),
  MSISDN: z.union([z.string().trim().max(20), z.number().int().positive()]).optional(),
}).passthrough();
function unwrapC2bPayload(value: unknown): unknown {
  if (value && typeof value === "object" && "Body" in value) return value.Body;
  return value;
}
export const mpesaC2bCallbackSchema = z.preprocess(unwrapC2bPayload, c2bCallbackFieldsSchema);
export const mpesaC2bMatchSchema = z.object({ paymentRequestId: z.uuid() }).strict();
export const mpesaIncomingPaymentQuerySchema = z.object({
  status: z.enum(["all", "pending", "awaiting_confirmation", "unmatched", "confirmed", "failed"]).default("all"),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  search: z.string().trim().max(100).default(""),
}).strict();

export const mpesaPaymentEvents = new EventEmitter();

export function normalizeKenyanPhone(phone: string): string | null {
  if (/^07\d{8}$/.test(phone)) return `254${phone.slice(1)}`;
  if (/^2547\d{8}$/.test(phone)) return phone;
  return null;
}

export function isMpesaC2bPaymentMatch(
  payment: { businessShortcode: string; amount: string; phone: string | null; accountReference: string },
  request: { amount: string; phone: string; accountReference: string | null },
  expectedShortcode: string,
  paymentType: "paybill" | "till",
) {
  if (
    payment.businessShortcode !== expectedShortcode
    || !payment.phone
    || payment.phone !== request.phone
    || (paymentType === "paybill" && !payment.accountReference)
    || (payment.accountReference
      && payment.accountReference.toUpperCase() !== request.accountReference?.toUpperCase())
  ) return false;
  return new Decimal(payment.amount).equals(request.amount);
}

export function uniqueMpesaC2bMatch<T>(candidates: T[]) {
  return candidates.length === 1 ? candidates[0] : undefined;
}

function getPublicHttpsUrl(value: string, expectedPath: string): URL | null {
  let callback: URL;
  try {
    callback = new URL(value);
  } catch {
    return null;
  }
  const callbackHost = callback.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    callback.protocol !== "https:"
    || callback.username
    || callback.password
    || isIP(callbackHost) !== 0
    || ["localhost", "local", "internal", "lan"].some((suffix) =>
      callbackHost === suffix || callbackHost.endsWith(`.${suffix}`))
    || callback.pathname !== expectedPath
  ) return null;
  return callback;
}

function getPublicCallbackUrl(value: string): URL | null {
  return getPublicHttpsUrl(value, "/api/mpesa/callback");
}

function getMpesaConfig(): MpesaConfig | null {
  const environment = process.env.MPESA_ENVIRONMENT;
  const consumerKey = process.env.MPESA_CONSUMER_KEY?.trim();
  const consumerSecret = process.env.MPESA_CONSUMER_SECRET?.trim();
  const shortcode = process.env.MPESA_SHORTCODE?.trim();
  const passkey = process.env.MPESA_PASSKEY?.trim();
  const callbackValue = process.env.MPESA_CALLBACK_URL?.trim();
  const callback = callbackValue ? getPublicCallbackUrl(callbackValue) : null;
  if (
    (environment !== "sandbox" && environment !== "production")
    || !consumerKey || !consumerSecret || !shortcode || !passkey || !callback
  ) return null;

  return {
    environment,
    consumerKey,
    consumerSecret,
    shortcode,
    passkey,
    callbackUrl: callback.toString(),
    transactionType: process.env.MPESA_TRANSACTION_TYPE?.trim() || "CustomerPayBillOnline",
    baseUrl: environment === "production"
      ? "https://api.safaricom.co.ke"
      : "https://sandbox.safaricom.co.ke",
  };
}

function getC2bConfig(): C2bConfig | null {
  const environment = process.env.MPESA_ENVIRONMENT;
  const consumerKey = process.env.MPESA_C2B_CONSUMER_KEY?.trim() || process.env.MPESA_CONSUMER_KEY?.trim();
  const consumerSecret = process.env.MPESA_C2B_CONSUMER_SECRET?.trim() || process.env.MPESA_CONSUMER_SECRET?.trim();
  const callbackToken = process.env.MPESA_C2B_CALLBACK_TOKEN?.trim();
  const shortcode = process.env.MPESA_C2B_SHORTCODE?.trim() || process.env.MPESA_SHORTCODE?.trim();
  const paymentType = process.env.MPESA_C2B_PAYMENT_TYPE?.trim().toLowerCase() || "paybill";
  const validationValue = process.env.MPESA_C2B_VALIDATION_URL?.trim();
  const confirmationValue = process.env.MPESA_C2B_CONFIRMATION_URL?.trim();
  const validationUrl = validationValue ? getPublicHttpsUrl(validationValue, "/api/mpesa/c2b/validation") : null;
  const confirmationUrl = confirmationValue ? getPublicHttpsUrl(confirmationValue, "/api/mpesa/c2b/confirmation") : null;
  if (
    (environment !== "sandbox" && environment !== "production")
    || !consumerKey
    || !consumerSecret
    || !callbackToken
    || !/^[A-Za-z0-9_-]{32,128}$/.test(callbackToken)
    || !shortcode
    || !/^\d{5,7}$/.test(shortcode)
    || (paymentType !== "paybill" && paymentType !== "till")
    || !validationUrl
    || !confirmationUrl
  ) return null;
  return {
    environment,
    consumerKey,
    consumerSecret,
    callbackToken,
    shortcode,
    paymentType,
    validationUrl: validationUrl.toString(),
    confirmationUrl: confirmationUrl.toString(),
    baseUrl: environment === "production"
      ? "https://api.safaricom.co.ke"
      : "https://sandbox.safaricom.co.ke",
  };
}

export function getMpesaAvailability() {
  const config = getMpesaConfig();
  if (config) return { configured: true, reason: null, requiresWholeShillings: true };

  const missing: string[] = [];
  const environment = process.env.MPESA_ENVIRONMENT;
  if (environment !== "sandbox" && environment !== "production") {
    missing.push('MPESA_ENVIRONMENT (set to "sandbox" or "production")');
  }
  const requiredSettings: Array<[string, string | undefined]> = [
    ["MPESA_CONSUMER_KEY", process.env.MPESA_CONSUMER_KEY],
    ["MPESA_CONSUMER_SECRET", process.env.MPESA_CONSUMER_SECRET],
    ["MPESA_SHORTCODE", process.env.MPESA_SHORTCODE],
    ["MPESA_PASSKEY", process.env.MPESA_PASSKEY],
  ];
  for (const [name, value] of requiredSettings) {
    if (!value?.trim()) missing.push(name);
  }
  const callbackValue = process.env.MPESA_CALLBACK_URL?.trim();
  if (!callbackValue) {
    missing.push("MPESA_CALLBACK_URL");
  } else if (!getPublicCallbackUrl(callbackValue)) {
    missing.push("MPESA_CALLBACK_URL (must be a public HTTPS URL ending in /api/mpesa/callback)");
  }
  return {
    configured: false,
    reason: `Missing or invalid server settings: ${missing.join(", ")}.`,
    requiresWholeShillings: true,
  };
}

export function getC2bAvailability() {
  const config = getC2bConfig();
  const paymentType = process.env.MPESA_C2B_PAYMENT_TYPE?.trim().toLowerCase() || "paybill";
  if (config) {
    return {
      configured: true,
      reason: null,
      shortcode: config.shortcode,
      paymentType: config.paymentType,
      accountReferenceRequired: config.paymentType === "paybill",
    };
  }
  const missing: string[] = [];
  const environment = process.env.MPESA_ENVIRONMENT;
  if (environment !== "sandbox" && environment !== "production") {
    missing.push('MPESA_ENVIRONMENT (set to "sandbox" or "production")');
  }
  if (!(process.env.MPESA_C2B_CONSUMER_KEY?.trim() || process.env.MPESA_CONSUMER_KEY?.trim())) {
    missing.push("MPESA_C2B_CONSUMER_KEY (or MPESA_CONSUMER_KEY)");
  }
  if (!(process.env.MPESA_C2B_CONSUMER_SECRET?.trim() || process.env.MPESA_CONSUMER_SECRET?.trim())) {
    missing.push("MPESA_C2B_CONSUMER_SECRET (or MPESA_CONSUMER_SECRET)");
  }
  const callbackToken = process.env.MPESA_C2B_CALLBACK_TOKEN?.trim();
  if (!callbackToken || !/^[A-Za-z0-9_-]{32,128}$/.test(callbackToken)) {
    missing.push("MPESA_C2B_CALLBACK_TOKEN (must be 32-128 URL-safe characters)");
  }
  const shortcode = process.env.MPESA_C2B_SHORTCODE?.trim() || process.env.MPESA_SHORTCODE?.trim();
  if (!shortcode) {
    missing.push("MPESA_C2B_SHORTCODE (or MPESA_SHORTCODE)");
  } else if (!/^\d{5,7}$/.test(shortcode)) {
    missing.push("MPESA_C2B_SHORTCODE (must be a 5-7 digit shortcode)");
  }
  if (paymentType !== "paybill" && paymentType !== "till") {
    missing.push('MPESA_C2B_PAYMENT_TYPE (set to "paybill" or "till")');
  }
  const validationValue = process.env.MPESA_C2B_VALIDATION_URL?.trim();
  if (!validationValue) {
    missing.push("MPESA_C2B_VALIDATION_URL");
  } else if (!getPublicHttpsUrl(validationValue, "/api/mpesa/c2b/validation")) {
    missing.push("MPESA_C2B_VALIDATION_URL (must be a public HTTPS URL ending in /api/mpesa/c2b/validation)");
  }
  const confirmationValue = process.env.MPESA_C2B_CONFIRMATION_URL?.trim();
  if (!confirmationValue) {
    missing.push("MPESA_C2B_CONFIRMATION_URL");
  } else if (!getPublicHttpsUrl(confirmationValue, "/api/mpesa/c2b/confirmation")) {
    missing.push("MPESA_C2B_CONFIRMATION_URL (must be a public HTTPS URL ending in /api/mpesa/c2b/confirmation)");
  }
  return {
    configured: false,
    reason: `Missing or invalid server settings: ${missing.join(", ")}.`,
    shortcode: null,
    paymentType: paymentType === "till" ? "till" as const : "paybill" as const,
    accountReferenceRequired: paymentType !== "till",
  };
}

export function getMpesaPaymentConfiguration() {
  return { stkPush: getMpesaAvailability(), c2b: getC2bAvailability() };
}

function hasValidC2bCallbackToken(config: C2bConfig, token: unknown) {
  if (typeof token !== "string" || token.length !== config.callbackToken.length) return false;
  return timingSafeEqual(Buffer.from(token), Buffer.from(config.callbackToken));
}

function parseJson<T>(value: string | T): T {
  return typeof value === "string" ? JSON.parse(value) as T : value;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function formatDarajaTimestamp(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}${part("month")}${part("day")}${part("hour")}${part("minute")}${part("second")}`;
}

class MpesaRequestError extends Error {
  constructor(message: string, readonly definitelyNotSubmitted: boolean) {
    super(message);
    this.name = "MpesaRequestError";
  }
}

async function getAccessToken(config: Pick<MpesaConfig, "baseUrl" | "consumerKey" | "consumerSecret">): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
      headers: { Authorization: `Basic ${Buffer.from(`${config.consumerKey}:${config.consumerSecret}`).toString("base64")}` },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new MpesaRequestError("Daraja authentication could not be reached.", true);
  }
  if (!response.ok) throw new MpesaRequestError("Daraja authentication was rejected.", true);
  const payload: unknown = await response.json().catch(() => null);
  if (!payload || typeof payload !== "object" || !("access_token" in payload)
    || typeof payload.access_token !== "string" || !payload.access_token) {
    throw new MpesaRequestError("Daraja did not return an access token.", true);
  }
  return payload.access_token;
}

async function requestStkPush(
  config: MpesaConfig,
  intent: Pick<IntentRow, "id" | "phone" | "amount" | "description" | "account_reference">,
) {
  const accessToken = await getAccessToken(config);
  const timestamp = formatDarajaTimestamp();
  const password = Buffer.from(`${config.shortcode}${config.passkey}${timestamp}`).toString("base64");
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/mpesa/stkpush/v1/processrequest`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        BusinessShortCode: config.shortcode,
        Password: password,
        Timestamp: timestamp,
        TransactionType: config.transactionType,
        Amount: new Decimal(intent.amount).toNumber(),
        PartyA: intent.phone,
        PartyB: config.shortcode,
        PhoneNumber: intent.phone,
        CallBackURL: config.callbackUrl,
        AccountReference: intent.account_reference ?? intent.id.replaceAll("-", "").slice(0, 12).toUpperCase(),
        TransactionDesc: intent.description,
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new MpesaRequestError("The STK Push outcome is unknown. Check payment status before retrying.", false);
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new MpesaRequestError(
      response.status >= 500
        ? "The STK Push outcome is unknown. Check payment status before retrying."
        : "Daraja rejected the STK Push request.",
      response.status < 500,
    );
  }
  if (!payload || typeof payload !== "object") {
    throw new MpesaRequestError("Daraja returned an invalid STK Push response. Check payment status before retrying.", false);
  }
  const responseBody = payload as Record<string, unknown>;
  if (String(responseBody.ResponseCode ?? "") !== "0") {
    throw new MpesaRequestError(
      typeof responseBody.ResponseDescription === "string"
        ? responseBody.ResponseDescription.slice(0, 255)
        : "Daraja did not accept the STK Push request.",
      true,
    );
  }
  if (
    typeof responseBody.CheckoutRequestID !== "string"
    || !responseBody.CheckoutRequestID
    || responseBody.CheckoutRequestID.length > 100
    || typeof responseBody.MerchantRequestID !== "string"
    || !responseBody.MerchantRequestID
    || responseBody.MerchantRequestID.length > 100
  ) {
    throw new MpesaRequestError("Daraja accepted the request without usable identifiers. Check payment status before retrying.", false);
  }
  return {
    checkoutRequestId: responseBody.CheckoutRequestID,
    merchantRequestId: responseBody.MerchantRequestID,
  };
}

async function queryStkPayment(config: MpesaConfig, checkoutRequestId: string) {
  const accessToken = await getAccessToken(config);
  const timestamp = formatDarajaTimestamp();
  const password = Buffer.from(`${config.shortcode}${config.passkey}${timestamp}`).toString("base64");
  const response = await fetch(`${config.baseUrl}/mpesa/stkpushquery/v1/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      BusinessShortCode: config.shortcode,
      Password: password,
      Timestamp: timestamp,
      CheckoutRequestID: checkoutRequestId,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("Daraja payment verification could not be completed.");
  const payload: unknown = await response.json().catch(() => null);
  if (!payload || typeof payload !== "object") throw new Error("Daraja returned an invalid payment verification response.");
  return payload as Record<string, unknown>;
}

type ProductRow = RowDataPacket & {
  id: number;
  sku: string;
  name: string;
  selling_price: string;
  purchase_price: string | null;
  tax_rate: string;
  on_hand: string;
  reserved: string;
};
type BatchRow = RowDataPacket & { id: number; quantity_remaining: string; expiry_date: string | null };
type PriceSnapshot = VerifiedMpesaPayment["priceSnapshots"][number];

async function createPaymentIntent(input: z.infer<typeof paymentIntentSchema>, idempotencyKey: string, user: AuthUser) {
  const normalizedPhone = input.phone ? normalizeKenyanPhone(input.phone) : null;
  if (input.paymentMethod === "stk_push" && !normalizedPhone) {
    throw new HttpError(400, "Enter a Kenyan mobile number as 07XXXXXXXX or 2547XXXXXXXX.");
  }
  const id = randomUUID();
  const accountReference = randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase();
  const saleInput: PaymentIntentInput = {
    ...(input.customerId !== undefined ? { customerId: input.customerId } : {}),
    items: input.items,
    discount: input.discount,
  };
  return withTransaction(async (connection) => {
    const [existingRows] = await connection.execute<Array<RowDataPacket & {
      id: string; status: MpesaStatus; payment_method: "stk_push" | "c2b_direct"; phone: string;
      description: string; account_reference: string | null; sale_input: string | PaymentIntentInput;
    }>>(
      "SELECT id, status, payment_method, phone, description, account_reference, sale_input FROM mpesa_payment_requests WHERE branch_id = ? AND idempotency_key = ? FOR UPDATE",
      [user.branchId, idempotencyKey],
    );
    if (existingRows[0]) {
      const savedInput = parseJson<PaymentIntentInput>(existingRows[0].sale_input);
      if (
        existingRows[0].payment_method !== input.paymentMethod
        || existingRows[0].phone !== (normalizedPhone ?? "")
        || existingRows[0].description !== input.description
        || canonicalJson(savedInput) !== canonicalJson(saleInput)
      ) throw new HttpError(409, "This idempotency key was already used for a different M-Pesa request.");
      return {
        id: existingRows[0].id,
        shouldSend: input.paymentMethod === "stk_push" && existingRows[0].status === "created",
      };
    }

    const [shifts] = await connection.execute<Array<RowDataPacket & { id: number }>>(
      "SELECT id FROM cashier_shifts WHERE branch_id = ? AND cashier_id = ? AND status = 'open' FOR UPDATE",
      [user.branchId, user.id],
    );
    const shiftId = shifts[0]?.id;
    if (!shiftId) throw new HttpError(409, "Open a cashier shift before requesting an M-Pesa payment.");
    if (input.customerId) {
      const [customers] = await connection.execute<Array<RowDataPacket & { id: number }>>(
        "SELECT id FROM customers WHERE id = ?",
        [input.customerId],
      );
      if (!customers[0]) throw new HttpError(404, "Customer not found.");
    }

    const [branchRows] = await connection.execute<Array<RowDataPacket & { allow_negative_stock: number }>>(
      "SELECT allow_negative_stock FROM branches WHERE id = ?",
      [user.branchId],
    );
    if (!branchRows[0]) throw new HttpError(403, "Your assigned branch is unavailable.");
    const allowNegativeStock = Boolean(branchRows[0].allow_negative_stock);
    const productById = new Map<number, ProductRow>();
    const batchesByProduct = new Map<number, BatchRow[]>();
    for (const productId of input.items.map((item) => item.productId).sort((a, b) => a - b)) {
      const [activeProducts] = await connection.execute<Array<RowDataPacket & { id: number }>>(
        "SELECT id FROM products WHERE id = ? AND is_active = TRUE",
        [productId],
      );
      if (!activeProducts[0]) throw new HttpError(404, `Product ${productId} is unavailable.`);
      await connection.execute(
        "INSERT INTO inventory (branch_id, product_id, on_hand, reserved) VALUES (?, ?, 0, 0) ON DUPLICATE KEY UPDATE product_id = VALUES(product_id)",
        [user.branchId, productId],
      );
      const [products] = await connection.execute<ProductRow[]>(
        `SELECT p.id, p.sku, p.name, p.selling_price, p.purchase_price, p.tax_rate, i.on_hand, i.reserved
         FROM products p JOIN inventory i ON i.product_id = p.id AND i.branch_id = ?
         WHERE p.id = ? AND p.is_active = TRUE FOR UPDATE`,
        [user.branchId, productId],
      );
      if (!products[0]) throw new HttpError(404, `Product ${productId} is unavailable.`);
      productById.set(productId, products[0]);
      const [batches] = await connection.execute<BatchRow[]>(
        `SELECT id, quantity_remaining, DATE_FORMAT(expiry_date, '%Y-%m-%d') AS expiry_date
         FROM inventory_batches
         WHERE branch_id = ? AND product_id = ? AND quantity_remaining > 0
         ORDER BY expiry_date IS NULL, expiry_date, id FOR UPDATE`,
        [user.branchId, productId],
      );
      batchesByProduct.set(productId, batches);
    }

    const amounts = calculateSaleAmounts(input.items.map((item) => {
      const product = productById.get(item.productId)!;
      return { price: product.selling_price, quantity: item.quantity, taxRate: product.tax_rate };
    }), input.discount);
    if (!amounts.total.greaterThan(0)) throw new HttpError(400, "The M-Pesa total must be greater than zero.");
    if (!amounts.total.isInteger()) {
      throw new HttpError(400, "Daraja M-Pesa payments require whole Kenyan shillings. Use cash or an approved split for totals with cents.");
    }

    const reservations: PaymentReservation[] = [];
    const priceSnapshots: PriceSnapshot[] = [];
    for (const item of input.items) {
      const product = productById.get(item.productId)!;
      const quantity = new Decimal(item.quantity);
      const available = new Decimal(product.on_hand).minus(product.reserved);
      const canOversell = allowNegativeStock && new Decimal(product.reserved).isZero();
      if (quantity.greaterThan(available) && !canOversell) {
        throw new HttpError(409, `Insufficient stock for ${product.name}; ${available.toFixed(3)} available.`);
      }
      const batchAllocation = allocateSaleBatches(batchesByProduct.get(product.id) ?? [], item.quantity);
      if (batchAllocation.unallocated.greaterThan(0) && !canOversell) {
        const eligible = quantity.minus(batchAllocation.unallocated);
        throw new HttpError(409, `Only ${eligible.toFixed(3)} unexpired batch units are available for ${product.name}.`);
      }
      const reservedQuantity = Decimal.min(quantity, Decimal.max(available, 0)).toDecimalPlaces(3);
      const allocations: PaymentReservation["allocations"] = [];
      let batchReservationRemaining = reservedQuantity;
      for (const allocation of batchAllocation.allocations) {
        if (batchReservationRemaining.isZero()) break;
        const reservedBatchQuantity = Decimal.min(allocation.quantity, batchReservationRemaining);
        if (reservedBatchQuantity.greaterThan(0)) {
          allocations.push({ batchId: allocation.batchId, quantity: reservedBatchQuantity.toFixed(3) });
          batchReservationRemaining = batchReservationRemaining.minus(reservedBatchQuantity);
        }
      }
      if (reservedQuantity.greaterThan(0)) {
        await connection.execute(
          "UPDATE inventory SET reserved = reserved + ? WHERE branch_id = ? AND product_id = ?",
          [reservedQuantity.toFixed(3), user.branchId, product.id],
        );
      }
      for (const allocation of allocations) {
        await connection.execute(
          "UPDATE inventory_batches SET quantity_remaining = quantity_remaining - ? WHERE id = ?",
          [allocation.quantity, allocation.batchId],
        );
      }
      reservations.push({ productId: product.id, quantity: reservedQuantity.toFixed(3), allocations });
      priceSnapshots.push({
        productId: product.id,
        unitPrice: product.selling_price,
        taxRate: product.tax_rate,
        unitCost: product.purchase_price,
      });
    }

    await connection.execute(
      `INSERT INTO mpesa_payment_requests
         (id, branch_id, cashier_id, shift_id, idempotency_key, status, payment_method, phone, account_reference,
          description, amount, sale_input, price_snapshots, reservations)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, user.branchId, user.id, shiftId, idempotencyKey,
        input.paymentMethod === "c2b_direct" ? "pending" : "created",
        input.paymentMethod, normalizedPhone ?? "", accountReference, input.description,
        amounts.total.toFixed(2), JSON.stringify(saleInput), JSON.stringify(priceSnapshots), JSON.stringify(reservations),
      ],
    );
    return { id, shouldSend: input.paymentMethod === "stk_push" };
  });
}

async function claimStkRequest(id: string): Promise<IntentRow | null> {
  return withTransaction(async (connection) => {
    const [rows] = await connection.execute<IntentRow[]>(
      "SELECT * FROM mpesa_payment_requests WHERE id = ? FOR UPDATE",
      [id],
    );
    const intent = rows[0];
    if (!intent || intent.status !== "created") return null;
    await connection.execute(
      "UPDATE mpesa_payment_requests SET status = 'requesting', last_checked_at = NULL WHERE id = ?",
      [id],
    );
    return { ...intent, status: "requesting" };
  });
}

async function releaseReservation(id: string, status: "failed" | "cancelled", message: string) {
  let branchId: number | null = null;
  await withTransaction(async (connection) => {
    const [rows] = await connection.execute<IntentRow[]>(
      "SELECT * FROM mpesa_payment_requests WHERE id = ? FOR UPDATE",
      [id],
    );
    const intent = rows[0];
    if (!intent) return;
    const canRelease = status === "failed"
      ? intent.payment_method === "stk_push" && ["requesting", "verifying"].includes(intent.status)
      : intent.payment_method === "c2b_direct" && intent.status === "pending";
    if (!canRelease) throw new HttpError(409, "The M-Pesa payment can no longer be safely cancelled.");
    const reservations = parseJson<VerifiedMpesaPayment["reservations"]>(intent.reservations);
    for (const reservation of reservations) {
      const quantity = new Decimal(reservation.quantity);
      if (quantity.greaterThan(0)) {
        const [updated] = await connection.execute(
          `UPDATE inventory SET reserved = reserved - ?
           WHERE branch_id = ? AND product_id = ? AND reserved >= ?`,
          [quantity.toFixed(3), intent.branch_id, reservation.productId, quantity.toFixed(3)],
        );
        if ((updated as { affectedRows: number }).affectedRows !== 1) {
          throw new HttpError(409, "The M-Pesa stock reservation could not be safely released.");
        }
      }
      for (const allocation of reservation.allocations) {
        await connection.execute(
          "UPDATE inventory_batches SET quantity_remaining = quantity_remaining + ? WHERE id = ?",
          [allocation.quantity, allocation.batchId],
        );
      }
    }
    await connection.execute(
      "UPDATE mpesa_payment_requests SET status = ?, error_message = ? WHERE id = ?",
      [status, message.slice(0, 255), id],
    );
    branchId = intent.branch_id;
  });
  if (branchId !== null) mpesaPaymentEvents.emit("update", branchId);
}

async function sendStkRequest(id: string) {
  const config = getMpesaConfig();
  if (!config) throw new HttpError(503, "Daraja credentials and a public HTTPS callback URL are not configured.");
  const intent = await claimStkRequest(id);
  if (!intent) return;
  try {
    const response = await requestStkPush(config, intent);
    await pool.execute(
      `UPDATE mpesa_payment_requests
       SET status = 'pending', merchant_request_id = ?, checkout_request_id = ?, error_message = NULL, last_checked_at = NULL
       WHERE id = ? AND status = 'requesting'`,
      [response.merchantRequestId, response.checkoutRequestId, id],
    );
    void processMpesaCallback(response.checkoutRequestId).catch((error: unknown) => {
      console.error("M-Pesa callback verification failed.", error instanceof Error ? error.message : "unknown error");
    });
  } catch (error) {
    if (error instanceof MpesaRequestError && error.definitelyNotSubmitted) {
      await releaseReservation(id, "failed", error.message);
    } else {
      await pool.execute(
        `UPDATE mpesa_payment_requests SET status = 'unknown', error_message = ?
         WHERE id = ? AND status = 'requesting'`,
        ["The request outcome is unknown. Check payment status before retrying.", id],
      );
    }
  }
}

export async function startMpesaPayment(
  input: z.infer<typeof paymentIntentSchema>,
  idempotencyKey: string,
  user: AuthUser,
) {
  const normalizedInput = paymentIntentSchema.parse(input);
  if (normalizedInput.paymentMethod === "stk_push" && !getMpesaConfig()) {
    throw new HttpError(503, "Daraja credentials and a public HTTPS callback URL are not configured.");
  }
  if (normalizedInput.paymentMethod === "c2b_direct" && !getC2bConfig()) {
    throw new HttpError(503, "Daraja C2B credentials, callback URLs, and payment type are not configured.");
  }
  const intent = await createPaymentIntent(normalizedInput, idempotencyKey, user);
  if (intent.shouldSend) await sendStkRequest(intent.id);
  mpesaPaymentEvents.emit("update", user.branchId);
  return getMpesaPaymentStatus(intent.id, user);
}

function callbackMetadata(callback: StkCallback) {
  return callback.CallbackMetadata?.Item.reduce<Record<string, string | number>>((result, item) => {
    if (item.Value !== undefined) result[item.Name] = item.Value;
    return result;
  }, {}) ?? {};
}

export async function receiveMpesaCallback(body: unknown) {
  const parsed = mpesaCallbackSchema.parse(body).Body.stkCallback;
  const metadata = callbackMetadata(parsed);
  await pool.execute(
    `INSERT INTO mpesa_callback_events
       (checkout_request_id, merchant_request_id, result_code, result_description, metadata)
     VALUES (?, ?, ?, ?, ?)`,
    [
      parsed.CheckoutRequestID, parsed.MerchantRequestID, Number(parsed.ResultCode),
      parsed.ResultDesc ?? "", JSON.stringify(metadata),
    ],
  );
  void processMpesaCallback(parsed.CheckoutRequestID).catch((error: unknown) => {
    console.error("M-Pesa callback verification failed.", error instanceof Error ? error.message : "unknown error");
  });
}

async function processMpesaCallback(checkoutRequestId: string) {
  const config = getMpesaConfig();
  if (!config) return;
  const [rows] = await pool.execute<IntentRow[]>(
    `SELECT p.*, e.result_code AS callback_result_code, e.merchant_request_id AS callback_merchant_request_id,
            e.metadata AS callback_metadata, e.result_description AS callback_result_description
     FROM mpesa_payment_requests p
     LEFT JOIN mpesa_callback_events e ON e.checkout_request_id = p.checkout_request_id
     WHERE p.checkout_request_id = ?
       AND (e.merchant_request_id = p.merchant_request_id OR e.merchant_request_id IS NULL)
     ORDER BY CASE WHEN e.result_code = 0 THEN 0 ELSE 1 END, e.received_at DESC
     LIMIT 1`,
    [checkoutRequestId],
  );
  const intent = rows[0] as (IntentRow & {
    callback_result_code: number | null;
    callback_merchant_request_id: string | null;
    callback_metadata: string | Record<string, string | number> | null;
    callback_result_description: string;
  }) | undefined;
  if (!intent || ["paid_pending_confirmation", "confirming", "succeeded", "failed", "cancelled"].includes(intent.status)) return;

  if (intent.callback_result_code !== null
    && intent.callback_merchant_request_id !== intent.merchant_request_id) return;
  const [claimed] = await pool.execute(
    `UPDATE mpesa_payment_requests SET status = 'verifying', last_checked_at = NOW()
     WHERE id = ? AND status NOT IN ('succeeded', 'failed', 'cancelled')
     AND (last_checked_at IS NULL OR last_checked_at < DATE_SUB(NOW(), INTERVAL 10 SECOND))`,
    [intent.id],
  );
  if ((claimed as { affectedRows: number }).affectedRows !== 1) return;

  try {
    const verification = await queryStkPayment(config, checkoutRequestId);
    const responseCode = String(verification.ResponseCode ?? "");
    if (responseCode !== "0") throw new Error("Daraja has not confirmed the payment yet.");
    if (
      String(verification.CheckoutRequestID ?? "") !== checkoutRequestId
      || String(verification.MerchantRequestID ?? "") !== intent.merchant_request_id
    ) throw new Error("Daraja verification identifiers do not match the request.");
    const rawResultCode = verification.ResultCode;
    if (
      (typeof rawResultCode !== "number" && (typeof rawResultCode !== "string" || !/^\d{1,5}$/.test(rawResultCode)))
      || !Number.isInteger(Number(rawResultCode))
    ) throw new Error("Daraja did not return a definitive payment result.");
    const resultCode = Number(rawResultCode);
    if (resultCode !== 0) {
      await releaseReservation(
        intent.id,
        "failed",
        typeof verification.ResultDesc === "string" ? verification.ResultDesc : "Daraja confirmed that the payment failed.",
      );
      await pool.execute(
        "UPDATE mpesa_callback_events SET processed_at = NOW() WHERE checkout_request_id = ?",
        [checkoutRequestId],
      );
      return;
    }

    if (intent.callback_result_code === null || Number(intent.callback_result_code) !== 0) {
      await pool.execute(
        `UPDATE mpesa_payment_requests SET error_message = ?
         WHERE id = ? AND status = 'verifying'`,
        ["Daraja is being checked; a successful callback with payment details is still required.", intent.id],
      );
      return;
    }

    const callbackMetadataValues = parseJson<Record<string, string | number>>(intent.callback_metadata ?? {});
    const callbackPhone = normalizeKenyanPhone(String(callbackMetadataValues.PhoneNumber ?? ""));
    const receiptCode = String(callbackMetadataValues.MpesaReceiptNumber ?? "").trim();
    const callbackAmount = callbackMetadataValues.Amount;
    let callbackAmountMatches = false;
    if (callbackAmount !== undefined) {
      try {
        callbackAmountMatches = new Decimal(String(callbackAmount)).equals(intent.amount);
      } catch {
        callbackAmountMatches = false;
      }
    }
    if (
      !callbackPhone
      || callbackPhone !== intent.phone
      || !receiptCode
      || receiptCode.length > 32
      || !callbackAmountMatches
      || (intent.mpesa_receipt_number !== null && intent.mpesa_receipt_number !== receiptCode)
    ) {
      await pool.execute(
        `UPDATE mpesa_payment_requests SET status = 'verifying', last_checked_at = NOW(),
         error_message = 'Callback details do not match the requested payment.'
         WHERE id = ? AND status = 'verifying'`,
        [intent.id],
      );
      return;
    }

    try {
      const [claimedReceipt] = await pool.execute(
        `UPDATE mpesa_payment_requests SET mpesa_receipt_number = ?
         WHERE id = ? AND status = 'verifying'
           AND (mpesa_receipt_number IS NULL OR mpesa_receipt_number = ?)`,
        [receiptCode, intent.id, receiptCode],
      );
      if ((claimedReceipt as { affectedRows: number }).affectedRows !== 1) {
        const [receiptRows] = await pool.execute<Array<RowDataPacket & { mpesa_receipt_number: string | null }>>(
          "SELECT mpesa_receipt_number FROM mpesa_payment_requests WHERE id = ?",
          [intent.id],
        );
        if (receiptRows[0]?.mpesa_receipt_number !== receiptCode) {
          throw new Error("The M-Pesa transaction code could not be reserved for this request.");
        }
      }
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ER_DUP_ENTRY") {
        throw new Error("This M-Pesa transaction code is already assigned to another payment.");
      }
      throw error;
    }

    await withTransaction(async (connection) => {
      const [currentRows] = await connection.execute<IntentRow[]>(
        "SELECT * FROM mpesa_payment_requests WHERE id = ? FOR UPDATE",
        [intent.id],
      );
      if (!currentRows[0] || currentRows[0].status !== "verifying") return;
      await connection.execute(
        `UPDATE mpesa_payment_requests SET status = 'paid_pending_confirmation', last_checked_at = NOW(),
         error_message = NULL WHERE id = ? AND status = 'verifying'`,
        [intent.id],
      );
      await connection.execute(
        "UPDATE mpesa_callback_events SET processed_at = NOW() WHERE checkout_request_id = ?",
        [checkoutRequestId],
      );
    });
    mpesaPaymentEvents.emit("update", intent.branch_id);
  } catch (error) {
    const message = error instanceof Error ? error.message : "The confirmed payment could not be finalized.";
    await pool.execute(
      `UPDATE mpesa_payment_requests SET status = 'verifying', error_message = ?
       WHERE id = ? AND status = 'verifying'`,
      [message.slice(0, 255), intent.id],
    );
  }
}

export function validateMpesaC2bRequest(body: unknown, token: unknown) {
  const config = getC2bConfig();
  if (!config || !hasValidC2bCallbackToken(config, token)) {
    return { ResultCode: 1, ResultDesc: "Rejected" };
  }
  const parsed = mpesaC2bCallbackSchema.safeParse(body);
  if (!parsed.success) return { ResultCode: 1, ResultDesc: "Rejected" };
  const amount = new Decimal(String(parsed.data.TransAmount));
  if (!amount.greaterThan(0) || amount.decimalPlaces() > 2) {
    return { ResultCode: 1, ResultDesc: "Rejected" };
  }
  return String(parsed.data.BusinessShortCode) === config.shortcode
    ? { ResultCode: 0, ResultDesc: "Accepted" }
    : { ResultCode: 1, ResultDesc: "Rejected" };
}

export async function registerMpesaC2bCallbacks() {
  const config = getC2bConfig();
  if (!config) throw new HttpError(503, getC2bAvailability().reason ?? "Daraja C2B is not configured.");
  const accessToken = await getAccessToken(config);
  const validationUrl = new URL(config.validationUrl);
  validationUrl.searchParams.set("token", config.callbackToken);
  const confirmationUrl = new URL(config.confirmationUrl);
  confirmationUrl.searchParams.set("token", config.callbackToken);
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/mpesa/c2b/v1/registerurl`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        ShortCode: config.shortcode,
        ResponseType: "Completed",
        ConfirmationURL: confirmationUrl.toString(),
        ValidationURL: validationUrl.toString(),
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new HttpError(502, "Daraja C2B callback registration could not be reached.");
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok || !payload || typeof payload !== "object") {
    throw new HttpError(502, "Daraja rejected C2B callback registration.");
  }
  const result = payload as Record<string, unknown>;
  if (result.ResponseCode === undefined || String(result.ResponseCode) !== "0") {
    throw new HttpError(502, "Daraja did not register the C2B callback URLs.");
  }
  return {
    registered: true,
    description: typeof result.ResponseDescription === "string"
      ? result.ResponseDescription.slice(0, 255)
      : "C2B callback URLs registered.",
  };
}

export async function receiveMpesaC2bConfirmation(body: unknown, token: unknown) {
  const config = getC2bConfig();
  if (!config) throw new HttpError(503, getC2bAvailability().reason ?? "Daraja C2B is not configured.");
  if (!hasValidC2bCallbackToken(config, token)) throw new HttpError(401, "Invalid C2B callback token.");
  const callback: C2bCallback = mpesaC2bCallbackSchema.parse(body);
  const transactionAmount = new Decimal(String(callback.TransAmount));
  if (!transactionAmount.greaterThan(0) || transactionAmount.decimalPlaces() > 2) {
    throw new HttpError(400, "The C2B transaction amount is invalid.");
  }
  const amount = transactionAmount.toFixed(2);
  const shortcode = String(callback.BusinessShortCode).trim();
  const accountReference = (callback.BillRefNumber ?? "").trim().toUpperCase();
  const phone = callback.MSISDN === undefined
    ? null
    : normalizeKenyanPhone(String(callback.MSISDN).trim());
  const result = await withTransaction(async (connection) => {
    const [existingRows] = await connection.execute<Array<RowDataPacket & {
      branch_id: number | null;
    }>>(
      "SELECT branch_id FROM mpesa_c2b_payments WHERE transaction_code = ? FOR UPDATE",
      [callback.TransID],
    );
    if (existingRows[0]) return { duplicate: true, branchId: existingRows[0].branch_id };

    let matchedIntent: IntentRow | undefined;
    if (shortcode === config.shortcode && phone && accountReference) {
      const [candidateRows] = await connection.execute<IntentRow[]>(
        `SELECT * FROM mpesa_payment_requests
         WHERE payment_method = 'c2b_direct' AND status = 'pending' AND amount = ? AND phone = ?
           AND account_reference = ?
         ORDER BY created_at ASC LIMIT 2 FOR UPDATE`,
        [amount, phone, accountReference],
      );
      const exactMatches = candidateRows.filter((candidate) => isMpesaC2bPaymentMatch(
        { businessShortcode: shortcode, amount, phone, accountReference },
        { amount: candidate.amount, phone: candidate.phone, accountReference: candidate.account_reference },
        config.shortcode,
        config.paymentType,
      ));
      matchedIntent = uniqueMpesaC2bMatch(exactMatches);
    }

    const status = matchedIntent ? "matched" : "unmatched";
    await connection.execute(
      `INSERT INTO mpesa_c2b_payments
         (transaction_code, business_shortcode, amount, account_reference, phone, transaction_time,
          branch_id, payment_request_id, status, matched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, IF(? IS NULL, NULL, NOW()))`,
      [
        callback.TransID, shortcode, amount, accountReference, phone,
        callback.TransTime ?? null, matchedIntent?.branch_id ?? null,
        matchedIntent?.id ?? null, status, matchedIntent?.id ?? null,
      ],
    );
    if (matchedIntent) {
      await connection.execute(
        `UPDATE mpesa_payment_requests SET status = 'paid_pending_confirmation',
         mpesa_receipt_number = ?, error_message = NULL, last_checked_at = NOW()
         WHERE id = ? AND status = 'pending'`,
        [callback.TransID, matchedIntent.id],
      );
    }
    return { duplicate: false, branchId: matchedIntent?.branch_id ?? null };
  });
  if (!result.duplicate) mpesaPaymentEvents.emit("update", result.branchId);
  return { accepted: true, duplicate: result.duplicate };
}

export async function listMpesaIncomingPayments(
  filters: z.infer<typeof mpesaIncomingPaymentQuerySchema>,
  user: AuthUser,
) {
  if (filters.from && filters.to && filters.from > filters.to) {
    throw new HttpError(400, "The start date must be on or before the end date.");
  }
  const requestStatuses: string[] | null = filters.status === "pending"
    ? ["created", "requesting", "pending", "verifying", "unknown"]
    : filters.status === "awaiting_confirmation"
      ? ["paid_pending_confirmation", "confirming"]
      : filters.status === "confirmed"
        ? ["succeeded"]
        : filters.status === "failed"
          ? ["failed", "cancelled"]
          : filters.status === "unmatched" ? null : [];
  const requestConditions = ["p.branch_id = ?"];
  const requestValues: Array<string | number> = [user.branchId];
  if (requestStatuses === null) {
    requestConditions.push("1 = 0");
  } else if (requestStatuses.length) {
    requestConditions.push(`p.status IN (${requestStatuses.map(() => "?").join(", ")})`);
    requestValues.push(...requestStatuses);
  }
  if (filters.from) {
    requestConditions.push("p.created_at >= ?");
    requestValues.push(`${filters.from} 00:00:00`);
  }
  if (filters.to) {
    requestConditions.push("p.created_at < DATE_ADD(?, INTERVAL 1 DAY)");
    requestValues.push(filters.to);
  }
  if (filters.search) {
    requestConditions.push("(p.phone LIKE ? OR p.account_reference LIKE ? OR p.mpesa_receipt_number LIKE ? OR u.name LIKE ?)");
    const searchTerm = `%${filters.search}%`;
    requestValues.push(searchTerm, searchTerm, searchTerm, searchTerm);
  }
  const [requestRows] = await pool.execute<Array<RowDataPacket & {
    id: string;
    payment_method: "stk_push" | "c2b_direct";
    status: MpesaStatus;
    amount: string;
    phone: string;
    account_reference: string | null;
    description: string;
    mpesa_receipt_number: string | null;
    sale_id: number | null;
    error_message: string | null;
    cashier: string;
    confirmed_by_name: string | null;
    created_at: Date;
    updated_at: Date;
  }>>(
    `SELECT p.id, p.payment_method, p.status, p.amount, p.phone, p.account_reference, p.description,
            p.mpesa_receipt_number, p.sale_id, p.error_message, p.created_at, p.updated_at,
            cashier.name AS cashier, confirmer.name AS confirmed_by_name
     FROM mpesa_payment_requests p
     JOIN users cashier ON cashier.id = p.cashier_id
     LEFT JOIN users confirmer ON confirmer.id = p.confirmed_by
     WHERE ${requestConditions.join(" AND ")}
     ORDER BY p.created_at DESC LIMIT 200`,
    requestValues,
  );
  const canSeeUnassigned = user.roles.includes("admin");
  const c2bConditions = ["c.status = 'unmatched'"];
  const c2bValues: Array<string | number> = [];
  if (canSeeUnassigned) {
    c2bConditions.push("(c.branch_id = ? OR c.branch_id IS NULL)");
    c2bValues.push(user.branchId);
  } else {
    c2bConditions.push("c.branch_id = ?");
    c2bValues.push(user.branchId);
  }
  if (filters.status !== "all" && filters.status !== "unmatched") c2bConditions.push("1 = 0");
  if (filters.from) {
    c2bConditions.push("c.received_at >= ?");
    c2bValues.push(`${filters.from} 00:00:00`);
  }
  if (filters.to) {
    c2bConditions.push("c.received_at < DATE_ADD(?, INTERVAL 1 DAY)");
    c2bValues.push(filters.to);
  }
  if (filters.search) {
    c2bConditions.push("(c.transaction_code LIKE ? OR c.phone LIKE ? OR c.account_reference LIKE ?)");
    const searchTerm = `%${filters.search}%`;
    c2bValues.push(searchTerm, searchTerm, searchTerm);
  }
  const [unmatchedRows] = await pool.execute<Array<RowDataPacket & {
    transaction_code: string;
    amount: string;
    phone: string | null;
    account_reference: string;
    transaction_time: string | null;
    branch_id: number | null;
    received_at: Date;
  }>>(
    `SELECT c.transaction_code, c.amount, c.phone, c.account_reference, c.transaction_time,
            c.branch_id, c.received_at
     FROM mpesa_c2b_payments c
     WHERE ${c2bConditions.join(" AND ")}
     ORDER BY c.received_at DESC LIMIT 200`,
    c2bValues,
  );
  const payments = [
    ...requestRows.map((row) => ({
      id: row.id,
      source: "payment_request" as const,
      paymentMethod: row.payment_method,
      status: row.status,
      amount: row.amount,
      phone: row.phone || null,
      accountReference: row.account_reference,
      description: row.description,
      receiptNumber: row.mpesa_receipt_number,
      saleId: row.sale_id,
      cashier: row.cashier,
      confirmedBy: row.confirmed_by_name,
      error: row.error_message,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    })),
    ...unmatchedRows.map((row) => ({
      id: row.transaction_code,
      source: "unmatched_c2b" as const,
      paymentMethod: "c2b_direct" as const,
      status: "unmatched" as const,
      amount: row.amount,
      phone: row.phone,
      accountReference: row.account_reference || null,
      description: "Direct M-Pesa payment",
      receiptNumber: row.transaction_code,
      saleId: null,
      cashier: null,
      confirmedBy: null,
      error: null,
      createdAt: row.received_at.toISOString(),
      updatedAt: row.received_at.toISOString(),
    })),
  ].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  return { payments };
}

export async function getMpesaC2bMatchCandidates(transactionCode: string, user: AuthUser) {
  if (!/^[A-Za-z0-9]{1,32}$/.test(transactionCode)) throw new HttpError(400, "Invalid M-Pesa transaction code.");
  const [transactionRows] = await pool.execute<Array<RowDataPacket & {
    transaction_code: string;
    business_shortcode: string;
    amount: string;
    account_reference: string;
    phone: string | null;
    branch_id: number | null;
    status: string;
  }>>(
    "SELECT transaction_code, business_shortcode, amount, account_reference, phone, branch_id, status FROM mpesa_c2b_payments WHERE transaction_code = ?",
    [transactionCode],
  );
  const transaction = transactionRows[0];
  if (!transaction || transaction.status !== "unmatched"
    || (transaction.branch_id !== null && transaction.branch_id !== user.branchId)
    || (!user.roles.includes("admin") && transaction.branch_id === null)) {
    throw new HttpError(404, "Unmatched M-Pesa payment not found.");
  }
  const config = getC2bConfig();
  if (!config || transaction.business_shortcode !== config.shortcode || !transaction.phone) return { candidates: [] };
  const values: Array<string | number> = [transaction.amount, transaction.phone, user.branchId];
  let referenceClause = "";
  if (transaction.account_reference) {
    referenceClause = "AND p.account_reference = ?";
    values.push(transaction.account_reference);
  }
  const [rows] = await pool.execute<Array<RowDataPacket & {
    id: string;
    amount: string;
    phone: string;
    account_reference: string | null;
    cashier: string;
    created_at: Date;
  }>>(
    `SELECT p.id, p.amount, p.phone, p.account_reference, u.name AS cashier, p.created_at
     FROM mpesa_payment_requests p
     JOIN users u ON u.id = p.cashier_id
     WHERE p.payment_method = 'c2b_direct' AND p.status = 'pending' AND p.amount = ?
       AND p.phone = ? AND p.branch_id = ? ${referenceClause}
     ORDER BY p.created_at ASC LIMIT 20`,
    values,
  );
  const exactMatches = rows.filter((row) => isMpesaC2bPaymentMatch(
    {
      businessShortcode: transaction.business_shortcode,
      amount: transaction.amount,
      phone: transaction.phone,
      accountReference: transaction.account_reference,
    },
    { amount: row.amount, phone: row.phone, accountReference: row.account_reference },
    config.shortcode,
    config.paymentType,
  ));
  return {
    candidates: exactMatches.map((row) => ({
      id: row.id,
      amount: row.amount,
      phone: row.phone,
      accountReference: row.account_reference,
      cashier: row.cashier,
      createdAt: row.created_at.toISOString(),
    })),
  };
}

export async function matchMpesaC2bPayment(
  transactionCode: string,
  input: z.infer<typeof mpesaC2bMatchSchema>,
  user: AuthUser,
) {
  if (!/^[A-Za-z0-9]{1,32}$/.test(transactionCode)) throw new HttpError(400, "Invalid M-Pesa transaction code.");
  const config = getC2bConfig();
  if (!config) throw new HttpError(503, getC2bAvailability().reason ?? "Daraja C2B is not configured.");
  const result = await withTransaction(async (connection) => {
    const [transactionRows] = await connection.execute<Array<RowDataPacket & {
      transaction_code: string;
      business_shortcode: string;
      amount: string;
      account_reference: string;
      phone: string | null;
      branch_id: number | null;
      status: string;
    }>>(
      "SELECT transaction_code, business_shortcode, amount, account_reference, phone, branch_id, status FROM mpesa_c2b_payments WHERE transaction_code = ? FOR UPDATE",
      [transactionCode],
    );
    const transaction = transactionRows[0];
    if (!transaction || transaction.status !== "unmatched"
      || (transaction.branch_id !== null && transaction.branch_id !== user.branchId)
      || (!user.roles.includes("admin") && transaction.branch_id === null)) {
      throw new HttpError(404, "Unmatched M-Pesa payment not found.");
    }
    if (transaction.business_shortcode !== config.shortcode || !transaction.phone) {
      throw new HttpError(409, "This incoming payment cannot be safely matched to a pending sale.");
    }
    const [requestRows] = await connection.execute<IntentRow[]>(
      `SELECT * FROM mpesa_payment_requests
       WHERE id = ? AND payment_method = 'c2b_direct' AND status = 'pending'
         AND amount = ? AND phone = ? AND branch_id = ?
         AND (? = '' OR account_reference = ?)
       FOR UPDATE`,
      [
        input.paymentRequestId, transaction.amount, transaction.phone, user.branchId,
        transaction.account_reference, transaction.account_reference,
      ],
    );
    const request = requestRows[0];
    if (!request || !isMpesaC2bPaymentMatch(
      {
        businessShortcode: transaction.business_shortcode,
        amount: transaction.amount,
        phone: transaction.phone,
        accountReference: transaction.account_reference,
      },
      { amount: request.amount, phone: request.phone, accountReference: request.account_reference },
      config.shortcode,
      config.paymentType,
    )) throw new HttpError(409, "The payment amount, phone, reference, or pending sale does not match.");
    await connection.execute(
      `UPDATE mpesa_c2b_payments SET branch_id = ?, payment_request_id = ?, status = 'matched',
       matched_by = ?, matched_at = NOW() WHERE transaction_code = ? AND status = 'unmatched'`,
      [request.branch_id, request.id, user.id, transactionCode],
    );
    await connection.execute(
      `UPDATE mpesa_payment_requests SET status = 'paid_pending_confirmation', mpesa_receipt_number = ?,
       error_message = NULL, last_checked_at = NOW()
       WHERE id = ? AND status = 'pending'`,
      [transactionCode, request.id],
    );
    await connection.execute(
      "INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details) VALUES (?, 'mpesa.payment_matched', 'mpesa_c2b_payment', ?, ?)",
      [user.id, transactionCode, JSON.stringify({ paymentRequestId: request.id, amount: transaction.amount })],
    );
    return { paymentRequestId: request.id, branchId: request.branch_id };
  });
  mpesaPaymentEvents.emit("update", result.branchId);
  return { transactionCode, paymentRequestId: result.paymentRequestId, status: "matched" as const };
}

export async function getMpesaPaymentStatus(id: string, user: AuthUser) {
  if (!z.uuid().safeParse(id).success) throw new HttpError(400, "Invalid M-Pesa payment request ID.");
  const [rows] = await pool.execute<IntentRow[]>(
    `SELECT * FROM mpesa_payment_requests
     WHERE id = ? AND branch_id = ? AND cashier_id = ? LIMIT 1`,
    [id, user.branchId, user.id],
  );
  const intent = rows[0];
  if (!intent) throw new HttpError(404, "M-Pesa payment request not found.");
  if (intent.checkout_request_id && !["paid_pending_confirmation", "confirming", "succeeded", "failed", "cancelled"].includes(intent.status)) {
    void processMpesaCallback(intent.checkout_request_id).catch((error: unknown) => {
      console.error("M-Pesa payment status verification failed.", error instanceof Error ? error.message : "unknown error");
    });
  }
  return {
    id: intent.id,
    status: intent.status,
    amount: intent.amount,
    description: intent.description,
    paymentMethod: intent.payment_method,
    accountReference: intent.account_reference,
    saleId: intent.sale_id,
    receiptNumber: intent.mpesa_receipt_number,
    error: intent.error_message,
  };
}

export async function confirmMpesaPayment(id: string, user: AuthUser) {
  if (!z.uuid().safeParse(id).success) throw new HttpError(400, "Invalid M-Pesa payment request ID.");
  const intent = await withTransaction(async (connection) => {
    const [rows] = await connection.execute<IntentRow[]>(
      "SELECT * FROM mpesa_payment_requests WHERE id = ? AND branch_id = ? FOR UPDATE",
      [id, user.branchId],
    );
    const current = rows[0];
    if (!current) throw new HttpError(404, "M-Pesa payment request not found.");
    if (current.status === "succeeded") return current;
    if (!["paid_pending_confirmation", "confirming"].includes(current.status)) {
      throw new HttpError(409, "Only a Daraja-verified payment can be confirmed.");
    }
    if (!current.mpesa_receipt_number) {
      throw new HttpError(409, "The verified M-Pesa transaction code is missing.");
    }
    if (current.status === "paid_pending_confirmation") {
      await connection.execute(
        "UPDATE mpesa_payment_requests SET status = 'confirming' WHERE id = ? AND status = 'paid_pending_confirmation'",
        [id],
      );
    }
    return current;
  });
  if (intent.status === "succeeded" && intent.sale_id !== null) {
    return { id, status: "succeeded" as const, saleId: intent.sale_id };
  }

  try {
    const saleInput = parseJson<PaymentIntentInput>(intent.sale_input);
    const input: SaleInput = saleSchema.parse({
      ...saleInput,
      payments: [{
        method: "mpesa",
        amount: intent.amount,
        providerReference: intent.mpesa_receipt_number,
      }],
    });
    const verified: VerifiedMpesaPayment = {
      reference: intent.mpesa_receipt_number!,
      amount: intent.amount,
      shiftId: intent.shift_id,
      priceSnapshots: parseJson<VerifiedMpesaPayment["priceSnapshots"]>(intent.price_snapshots),
      reservations: parseJson<VerifiedMpesaPayment["reservations"]>(intent.reservations),
    };
    const sale = await createSale(input, intent.idempotency_key, {
      id: intent.cashier_id,
      name: "",
      email: "",
      branchId: intent.branch_id,
      roles: [],
    }, verified);
    await withTransaction(async (connection) => {
      const [rows] = await connection.execute<IntentRow[]>(
        "SELECT * FROM mpesa_payment_requests WHERE id = ? AND branch_id = ? FOR UPDATE",
        [id, user.branchId],
      );
      const current = rows[0];
      if (!current) throw new HttpError(404, "M-Pesa payment request not found.");
      if (current.status === "succeeded") return;
      if (current.status !== "confirming") {
        throw new HttpError(409, "This M-Pesa payment is no longer awaiting confirmation.");
      }
      await connection.execute(
        `UPDATE mpesa_payment_requests SET status = 'succeeded', sale_id = ?, confirmed_by = ?,
         confirmed_at = NOW(), error_message = NULL WHERE id = ? AND status = 'confirming'`,
        [sale.id, user.id, id],
      );
      await connection.execute(
        `UPDATE mpesa_c2b_payments SET status = 'confirmed', confirmed_at = NOW()
         WHERE payment_request_id = ? AND status = 'matched'`,
        [id],
      );
      await connection.execute(
        "INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details) VALUES (?, 'mpesa.payment_confirmed', 'mpesa_payment_request', ?, ?)",
        [user.id, id, JSON.stringify({ receiptNumber: intent.mpesa_receipt_number, saleId: sale.id })],
      );
    });
    mpesaPaymentEvents.emit("update", intent.branch_id);
    return { id, status: "succeeded" as const, saleId: sale.id };
  } catch (error) {
    await pool.execute(
      `UPDATE mpesa_payment_requests SET status = 'paid_pending_confirmation', error_message = ?
       WHERE id = ? AND status = 'confirming'`,
      [(error instanceof Error ? error.message : "The confirmed payment could not be finalized.").slice(0, 255), id],
    );
    throw error;
  }
}

export async function cancelFailedMpesaPayment(id: string, user: AuthUser) {
  if (!z.uuid().safeParse(id).success) throw new HttpError(400, "Invalid M-Pesa payment request ID.");
  const [rows] = await pool.execute<Array<RowDataPacket & {
    status: MpesaStatus;
    payment_method: "stk_push" | "c2b_direct";
  }>>(
    `SELECT status, payment_method FROM mpesa_payment_requests
     WHERE id = ? AND branch_id = ? AND cashier_id = ? LIMIT 1`,
    [id, user.branchId, user.id],
  );
  const intent = rows[0];
  if (!intent || !(intent.status === "failed"
    || (intent.status === "pending" && intent.payment_method === "c2b_direct"))) {
    throw new HttpError(409, "Only a failed STK request or an unpaid direct request can be cancelled.");
  }
  if (intent.payment_method === "c2b_direct") {
    await releaseReservation(id, "cancelled", "The cashier cancelled the direct payment request.");
  } else {
    const [result] = await pool.execute(
      `UPDATE mpesa_payment_requests SET status = 'cancelled'
       WHERE id = ? AND branch_id = ? AND cashier_id = ? AND status = 'failed'`,
      [id, user.branchId, user.id],
    );
    if ((result as { affectedRows: number }).affectedRows !== 1) {
      throw new HttpError(409, "Only a failed M-Pesa request can be cancelled.");
    }
    mpesaPaymentEvents.emit("update", user.branchId);
  }
  return { id, status: "cancelled" as const };
}
