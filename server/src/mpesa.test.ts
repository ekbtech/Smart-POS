import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getC2bAvailability, getMpesaAvailability, mpesaCallbackSchema, mpesaC2bCallbackSchema,
  isMpesaC2bPaymentMatch, mpesaPaymentRequestSchema, normalizeKenyanPhone, uniqueMpesaC2bMatch,
  validateMpesaC2bRequest,
} from "./mpesa.js";

afterEach(() => vi.unstubAllEnvs());

describe("M-Pesa payment validation", () => {
  it("normalizes the supported Kenyan mobile number formats", () => {
    expect(normalizeKenyanPhone("0712345678")).toBe("254712345678");
    expect(normalizeKenyanPhone("254712345678")).toBe("254712345678");
    expect(normalizeKenyanPhone("0112345678")).toBeNull();
    expect(normalizeKenyanPhone("+254712345678")).toBeNull();
  });

  it("requires a valid Kenyan phone and unique product lines", () => {
    const request = {
      items: [{ productId: 3, quantity: "1.25" }],
      discount: "0.00",
      phone: "0712345678",
      description: "Retail sale",
    };
    expect(mpesaPaymentRequestSchema.safeParse(request).success).toBe(true);
    expect(mpesaPaymentRequestSchema.safeParse({ ...request, description: "Retail purchase" }).success).toBe(false);
    expect(mpesaPaymentRequestSchema.safeParse({ ...request, phone: "12345" }).success).toBe(false);
    expect(mpesaPaymentRequestSchema.safeParse({
      ...request,
      items: [...request.items, { productId: 3, quantity: "1" }],
    }).success).toBe(false);
    expect(mpesaPaymentRequestSchema.safeParse({
      ...request,
      paymentMethod: "c2b_direct",
    }).success).toBe(true);
    expect(mpesaPaymentRequestSchema.safeParse({
      ...request,
      paymentMethod: "c2b_direct",
      phone: undefined,
    }).success).toBe(false);
  });

  it("reports Daraja available only with server credentials and a public HTTPS callback", () => {
    vi.stubEnv("MPESA_ENVIRONMENT", "sandbox");
    vi.stubEnv("MPESA_CONSUMER_KEY", "test-key");
    vi.stubEnv("MPESA_CONSUMER_SECRET", "test-secret");
    vi.stubEnv("MPESA_SHORTCODE", "123456");
    vi.stubEnv("MPESA_PASSKEY", "test-passkey");
    vi.stubEnv("MPESA_CALLBACK_URL", "http://localhost/api/mpesa/callback");
    expect(getMpesaAvailability().configured).toBe(false);
    expect(getMpesaAvailability().reason).toContain("MPESA_CALLBACK_URL");

    vi.stubEnv("MPESA_CALLBACK_URL", "https://192.168.1.20/api/mpesa/callback");
    expect(getMpesaAvailability().configured).toBe(false);
    vi.stubEnv("MPESA_CALLBACK_URL", "https://api.local/api/mpesa/callback");
    expect(getMpesaAvailability().configured).toBe(false);

    vi.stubEnv("MPESA_CALLBACK_URL", "https://api.example.com/api/mpesa/callback");
    expect(getMpesaAvailability()).toEqual({
      configured: true,
      reason: null,
      requiresWholeShillings: true,
    });
  });

  it("reports missing setting names without exposing configured values", () => {
    vi.stubEnv("MPESA_ENVIRONMENT", "sandbox");
    vi.stubEnv("MPESA_CONSUMER_KEY", "");
    vi.stubEnv("MPESA_CONSUMER_SECRET", "must-not-be-returned");
    vi.stubEnv("MPESA_SHORTCODE", "123456");
    vi.stubEnv("MPESA_PASSKEY", "test-passkey");
    vi.stubEnv("MPESA_CALLBACK_URL", "https://api.example.com/api/mpesa/callback");

    const availability = getMpesaAvailability();
    expect(availability.configured).toBe(false);
    expect(availability.reason).toContain("MPESA_CONSUMER_KEY");
    expect(availability.reason).not.toContain("must-not-be-returned");
  });

  it("accepts Daraja STK callbacks with result metadata and rejects malformed result codes", () => {
    const callback = {
      Body: {
        stkCallback: {
          MerchantRequestID: "merchant-1",
          CheckoutRequestID: "checkout-1",
          ResultCode: 0,
          ResultDesc: "Success",
          CallbackMetadata: { Item: [{ Name: "Amount", Value: 12 }, { Name: "MpesaReceiptNumber", Value: "QWERTY1234" }] },
        },
      },
    };
    expect(mpesaCallbackSchema.safeParse(callback).success).toBe(true);
    expect(mpesaCallbackSchema.safeParse({
      ...callback,
      Body: { stkCallback: { ...callback.Body.stkCallback, ResultCode: "success" } },
    }).success).toBe(false);
  });

  it("requires public C2B callback URLs and only exposes non-secret setup diagnostics", () => {
    vi.stubEnv("MPESA_ENVIRONMENT", "sandbox");
    vi.stubEnv("MPESA_CONSUMER_KEY", "");
    vi.stubEnv("MPESA_CONSUMER_SECRET", "");
    vi.stubEnv("MPESA_C2B_CONSUMER_KEY", "c2b-test-key");
    vi.stubEnv("MPESA_C2B_CONSUMER_SECRET", "must-not-be-returned");
    vi.stubEnv("MPESA_C2B_SHORTCODE", "123456");
    vi.stubEnv("MPESA_C2B_CALLBACK_TOKEN", "test-c2b-callback-token-123456789012345");
    vi.stubEnv("MPESA_C2B_PAYMENT_TYPE", "paybill");
    vi.stubEnv("MPESA_C2B_VALIDATION_URL", "https://api.example.com/api/mpesa/c2b/validation");
    vi.stubEnv("MPESA_C2B_CONFIRMATION_URL", "http://localhost/api/mpesa/c2b/confirmation");
    expect(getC2bAvailability().configured).toBe(false);
    expect(getC2bAvailability().reason).toContain("MPESA_C2B_CONFIRMATION_URL");
    expect(getC2bAvailability().reason).not.toContain("must-not-be-returned");

    vi.stubEnv("MPESA_C2B_CONFIRMATION_URL", "https://api.example.com/api/mpesa/c2b/confirmation");
    expect(getC2bAvailability()).toMatchObject({
      configured: true,
      shortcode: "123456",
      paymentType: "paybill",
      accountReferenceRequired: true,
    });
  });

  it("validates C2B callbacks and rejects a different shortcode or invalid amount", () => {
    vi.stubEnv("MPESA_ENVIRONMENT", "sandbox");
    vi.stubEnv("MPESA_CONSUMER_KEY", "test-key");
    vi.stubEnv("MPESA_CONSUMER_SECRET", "test-secret");
    vi.stubEnv("MPESA_C2B_SHORTCODE", "123456");
    vi.stubEnv("MPESA_C2B_CALLBACK_TOKEN", "test-c2b-callback-token-123456789012345");
    vi.stubEnv("MPESA_C2B_VALIDATION_URL", "https://api.example.com/api/mpesa/c2b/validation");
    vi.stubEnv("MPESA_C2B_CONFIRMATION_URL", "https://api.example.com/api/mpesa/c2b/confirmation");
    const callback = {
      TransID: "QWERTY12345",
      TransTime: "20260411101530",
      TransAmount: "250.00",
      BusinessShortCode: "123456",
      BillRefNumber: "A1B2C3D4",
      MSISDN: "254712345678",
    };
    expect(mpesaC2bCallbackSchema.safeParse(callback).success).toBe(true);
    const token = "test-c2b-callback-token-123456789012345";
    expect(validateMpesaC2bRequest(callback, token)).toEqual({ ResultCode: 0, ResultDesc: "Accepted" });
    expect(validateMpesaC2bRequest(callback, "wrong-token"))
      .toEqual({ ResultCode: 1, ResultDesc: "Rejected" });
    expect(validateMpesaC2bRequest({ ...callback, BusinessShortCode: "654321" }, token))
      .toEqual({ ResultCode: 1, ResultDesc: "Rejected" });
    expect(mpesaC2bCallbackSchema.safeParse({ ...callback, TransAmount: "1.999" }).success).toBe(false);
    expect(validateMpesaC2bRequest({ ...callback, TransAmount: "0" }, token))
      .toEqual({ ResultCode: 1, ResultDesc: "Rejected" });
  });

  it("only considers exact C2B amount, phone and supplied reference matches", () => {
    const payment = {
      businessShortcode: "123456",
      amount: "250.00",
      phone: "254712345678",
      accountReference: "AB12CD34",
    };
    const request = {
      amount: "250.00",
      phone: "254712345678",
      accountReference: "AB12CD34",
    };
    expect(isMpesaC2bPaymentMatch(payment, request, "123456", "paybill")).toBe(true);
    expect(isMpesaC2bPaymentMatch(payment, { ...request, amount: "250.01" }, "123456", "paybill")).toBe(false);
    expect(isMpesaC2bPaymentMatch(payment, { ...request, phone: "254711111111" }, "123456", "paybill")).toBe(false);
    expect(isMpesaC2bPaymentMatch(payment, { ...request, accountReference: "WRONG" }, "123456", "paybill")).toBe(false);
    expect(isMpesaC2bPaymentMatch({ ...payment, accountReference: "" }, request, "123456", "paybill")).toBe(false);
    expect(isMpesaC2bPaymentMatch({ ...payment, accountReference: "" }, request, "123456", "till")).toBe(true);
    expect(uniqueMpesaC2bMatch([request])).toEqual(request);
    expect(uniqueMpesaC2bMatch([request, request])).toBeUndefined();
  });
});
