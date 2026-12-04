import { describe, expect, it } from "vitest";
import {
  calculateRefundAmount, calculateShiftExpectedCash, cashMovementsBatchSchema,
  closeShiftSchema, openShiftSchema, purchaseOrderSchema, receiveSchema,
  updateCustomerSchema, updateSupplierSchema,
} from "./operations.js";

describe("customer and supplier updates", () => {
  it("accepts partial contact updates but rejects empty or invalid updates", () => {
    expect(updateCustomerSchema.safeParse({ phone: "0712345678" }).success).toBe(true);
    expect(updateCustomerSchema.safeParse({}).success).toBe(false);
    expect(updateCustomerSchema.safeParse({ unexpected: "field" }).success).toBe(false);
    expect(updateCustomerSchema.safeParse({ email: "not-an-email" }).success).toBe(false);

    expect(updateSupplierSchema.safeParse({ taxPin: "P051234567X" }).success).toBe(true);
    expect(updateSupplierSchema.safeParse({}).success).toBe(false);
    expect(updateSupplierSchema.safeParse({ unexpected: "field" }).success).toBe(false);
    expect(updateSupplierSchema.safeParse({ email: "not-an-email" }).success).toBe(false);
  });
});

describe("purchase and stock workflows", () => {
  it("accepts fractional stock receipts and rejects duplicate products in an order", () => {
    expect(purchaseOrderSchema.safeParse({
      supplierId: 1,
      items: [{ productId: 2, quantity: "1.25", unitCost: "12.50" }],
    }).success).toBe(true);
    expect(purchaseOrderSchema.safeParse({
      supplierId: 1,
      items: [
        { productId: 2, quantity: "1", unitCost: "12.50" },
        { productId: 2, quantity: "2", unitCost: "12.50" },
      ],
    }).success).toBe(false);
  });

  it("requires a positive received quantity", () => {
    expect(receiveSchema.safeParse({
      idempotencyKey: "receipt-1",
      items: [{ purchaseOrderItemId: 2, quantity: "0" }],
    }).success).toBe(false);
    expect(receiveSchema.safeParse({
      idempotencyKey: "receipt-1",
      items: [{ purchaseOrderItemId: 2, quantity: "1.250" }],
    }).success).toBe(true);
    expect(receiveSchema.safeParse({
      idempotencyKey: "receipt-1",
      items: [
        { purchaseOrderItemId: 2, quantity: "1" },
        { purchaseOrderItemId: 2, quantity: "1" },
      ],
    }).success).toBe(false);
  });
});

describe("refund arithmetic", () => {
  it("keeps partial refunds within the original paid line total and returns the remainder on final return", () => {
    const first = calculateRefundAmount("10.00", "3", "0", "0.00", "1");
    const second = calculateRefundAmount("10.00", "3", "1", first.toFixed(2), "1");
    const final = calculateRefundAmount("10.00", "3", "2", first.plus(second).toFixed(2), "1");
    expect(first.toFixed(2)).toBe("3.33");
    expect(second.toFixed(2)).toBe("3.33");
    expect(final.toFixed(2)).toBe("3.34");
    expect(first.plus(second).plus(final).toFixed(2)).toBe("10.00");
  });

  describe("cashier shift setup", () => {
    it("accepts an optional counter number while validating the opening float", () => {
      expect(openShiftSchema.safeParse({ openingCash: "250.00", counterNumber: "Till 2" }).success).toBe(true);
      expect(openShiftSchema.safeParse({ openingCash: "250.00", counterNumber: "x".repeat(41) }).success).toBe(false);
      expect(openShiftSchema.safeParse({ openingCash: "-1" }).success).toBe(false);
    });

    it("validates shift opening notes and date while calculating cash refunds in expected drawer cash", () => {
      expect(openShiftSchema.safeParse({
        openingCash: "250.00", openedAt: "2026-12-03T07:30:00.000Z", openingNotes: "Opening float checked",
      }).success).toBe(true);
      expect(openShiftSchema.safeParse({ openingCash: "250.00", openedAt: "not-a-date" }).success).toBe(false);
      expect(calculateShiftExpectedCash({
        openingCash: "100.00", cashSales: "75.25", cashIn: "20.00", cashOut: "5.00",
        cashRefunds: "10.25", cashExpenses: "4.00",
      })).toBe("176.00");
    });

    it("accepts a bounded batch of cash-in and cash-out movements with optional references", () => {
      expect(cashMovementsBatchSchema.safeParse({
        items: [
          { type: "deposit", amount: "20.00", description: "Float top-up", reference: "REF-1" },
          { type: "withdrawal", amount: "5.00", description: "Petty cash" },
        ],
      }).success).toBe(true);
      expect(cashMovementsBatchSchema.safeParse({ items: [] }).success).toBe(false);
    });

    it("accepts cashier cash-count notes but rejects client-supplied reconciliation values", () => {
      expect(closeShiftSchema.safeParse({ actualCash: "176.00", closingNotes: "Drawer counted" }).success).toBe(true);
      expect(closeShiftSchema.safeParse({ actualCash: "176.00", expectedCash: "180.00" }).success).toBe(false);
    });
  });
});
