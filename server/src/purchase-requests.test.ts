import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "./auth.js";

const { executeMock, withTransactionMock } = vi.hoisted(() => ({
  executeMock: vi.fn(),
  withTransactionMock: vi.fn(),
}));

vi.mock("./db.js", () => ({
  pool: { execute: executeMock },
  withTransaction: withTransactionMock,
}));

import {
  approvePurchaseRequest, calculatePurchaseRequestTotals, createManualDraftOrder,
  createManualDraftOrderSchema, createPurchaseRequest, createPurchaseRequestSchema, rejectPurchaseRequestSchema,
  listPurchaseRequests, submitPurchaseRequest,
} from "./purchase-requests.js";

const cashier: AuthUser = {
  id: 8, name: "Cashier", email: "cashier@example.test", branchId: 3, roles: ["cashier"], modules: ["purchases"],
};
const admin: AuthUser = {
  id: 1, name: "Admin", email: "admin@example.test", branchId: 1, roles: ["admin"], modules: ["purchases", "stock_receiving"],
};

describe("purchase request calculations", () => {
  it("calculates discounted taxable lines and final request totals with decimal arithmetic", () => {
    const result = calculatePurchaseRequestTotals([{
      productId: 12, quantity: "2", unitCost: "10.00", discountAmount: "1.00", taxRate: "16.00",
    }]);

    expect(result).toEqual({
      lines: [{
        productId: 12, quantity: "2.000", unitCost: "10.00", taxRate: "16.00",
        subtotal: "20.00", discountAmount: "1.00", taxAmount: "3.04", total: "22.04",
      }],
      subtotal: "20.00", discount: "1.00", tax: "3.04", total: "22.04",
    });
    expect(() => calculatePurchaseRequestTotals([{
      productId: 12, quantity: "1", unitCost: "10.00", discountAmount: "10.01", taxRate: "16.00",
    }])).toThrow("A line discount cannot exceed that line's subtotal.");
  });

  it("validates request items, duplicate product lines, and mandatory rejection reasons", () => {
    const validLine = { productId: 12, quantity: "1.25", unitCost: "9.50" };
    expect(createPurchaseRequestSchema.safeParse({
      supplierId: 4, items: [validLine], status: "pending_approval",
    }).success).toBe(true);
    expect(createPurchaseRequestSchema.safeParse({
      supplierId: 4, items: [validLine, validLine],
    }).success).toBe(false);
    expect(createManualDraftOrderSchema.safeParse({
      status: "draft", items: [validLine],
    }).success).toBe(true);
    expect(rejectPurchaseRequestSchema.safeParse({ reason: " " }).success).toBe(false);
    expect(createManualDraftOrderSchema.safeParse({
      items: [{ productId: 12, quantity: "1", unitCost: "0" }],
    }).success).toBe(false);
  });
});

describe("purchase request persistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executeMock.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT id FROM suppliers")) return [[{ id: 4 }], []];
      if (sql.includes("FROM products") && sql.includes("FOR UPDATE")) {
        return [[{ id: 12, sku: "RICE-001", name: "Rice", unit: "kg", tax_rate: "16.00", is_active: 1 }], []];
      }
      if (sql.startsWith("SELECT DISTINCT u.id")) return [[{ id: 1 }], []];
      if (sql.startsWith("INSERT INTO purchase_requests")) return [{ insertId: 31 }, []];
      if (sql.startsWith("INSERT INTO purchase_orders")) return [{ insertId: 91 }, []];
      if (sql.startsWith("SELECT order_number FROM purchase_orders")) return [[{ order_number: "PO-20261202-ABC12345" }], []];
      if (sql.startsWith("SELECT id, request_number, request_type, branch_id, supplier_id")) {
        return [[{
          id: 31, request_number: "PR-20261202-ABC12345", request_type: "purchase_request", branch_id: 3, supplier_id: 4,
          requested_by: 8, status: "pending_approval", notes: "Urgent",
        }], []];
      }
      if (sql.startsWith("SELECT product_id, requested_quantity, unit_cost")) {
        return [[{ product_id: 12, requested_quantity: "2.000", unit_cost: "10.00" }], []];
      }
      if (sql.startsWith("SELECT id, order_number, status FROM purchase_orders WHERE purchase_request_id")) {
        return [[{ id: 91, order_number: "PO-20261202-ABC12345", status: "pending_approval" }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    withTransactionMock.mockImplementation(async (work) => work({ execute: executeMock } as never));
  });

  it("persists server-calculated requests and notifies admins without changing inventory", async () => {
    const result = await createPurchaseRequest({
      supplierId: 4,
      notes: "Urgent",
      status: "pending_approval",
      items: [{ productId: 12, quantity: "2", unitCost: "10.00", discountAmount: "1.00" }],
    }, cashier);

    expect(result).toMatchObject({
      status: "pending_approval", subtotal: "20.00", discount: "1.00", tax: "3.04", total: "22.04",
    });
    const requestInsert = executeMock.mock.calls.find(([sql]) => String(sql).startsWith("INSERT INTO purchase_requests"));
    expect(requestInsert?.[1]).toEqual(expect.arrayContaining([
      3, 4, 8, "pending_approval", "Urgent", "20.00", "1.00", "3.04", "22.04",
    ]));
    expect(executeMock).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO purchase_request_items"),
      [31, 12, "RICE-001", "Rice", "kg", "2.000", "10.00", "16.00", "20.00", "1.00", "3.04", "22.04"],
    );
    expect(executeMock.mock.calls.some(([sql]) => /inventory|stock_movements/i.test(String(sql)))).toBe(false);
    expect(executeMock.mock.calls.some(([sql]) => String(sql).includes("purchase_request_notifications"))).toBe(true);
  });

  it("creates an optional-supplier manual order in the approval queue without changing stock", async () => {
    const result = await createManualDraftOrder({
      supplierId: null,
      items: [{ productId: 12, quantity: "2", unitCost: "10.00" }],
    }, cashier);

    expect(result).toMatchObject({
      purchaseOrderId: 91, status: "pending_approval", subtotal: "20.00", tax: "0.00", total: "20.00",
    });
    expect(executeMock.mock.calls.some(([sql, params]) =>
      String(sql).startsWith("INSERT INTO purchase_orders")
        && String(sql).includes("'pending_approval'")
        && Array.isArray(params) && params.includes(null),
    )).toBe(true);
    expect(executeMock.mock.calls.some(([sql]) => /inventory|stock_movements/i.test(String(sql)))).toBe(false);
    expect(executeMock.mock.calls.some(([sql]) => String(sql).includes("purchase_request_notifications"))).toBe(true);
  });

  it("saves a manual draft without creating an approval order or notifying administrators", async () => {
    const result = await createManualDraftOrder({
      status: "draft",
      supplierId: null,
      notes: "Save for later",
      items: [{ productId: 12, quantity: "2", unitCost: "10.00" }],
    }, cashier);

    expect(result).toMatchObject({
      id: 31, purchaseOrderId: null, status: "draft", subtotal: "20.00", total: "20.00",
    });
    expect(executeMock.mock.calls.some(([sql, params]) =>
      String(sql).startsWith("INSERT INTO purchase_requests")
        && Array.isArray(params) && params.includes("draft"),
    )).toBe(true);
    expect(executeMock.mock.calls.some(([sql]) => String(sql).startsWith("INSERT INTO purchase_orders"))).toBe(false);
    expect(executeMock.mock.calls.some(([sql]) => String(sql).includes("purchase_request_notifications"))).toBe(false);
    expect(executeMock.mock.calls.some(([sql]) => /inventory|stock_movements/i.test(String(sql)))).toBe(false);
  });

  it("keeps unsubmitted manual drafts out of the administrator approval list", async () => {
    executeMock.mockResolvedValueOnce([[], []]);

    await expect(listPurchaseRequests(admin)).resolves.toEqual([]);

    expect(executeMock).toHaveBeenCalledWith(
      expect.stringContaining("NOT (pr.request_type = 'manual_order' AND pr.status = 'draft')"),
      [],
    );
  });

  it("submits a saved manual draft into approvals without changing inventory", async () => {
    executeMock.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT id, request_number, request_type, branch_id, requested_by")) {
        return [[{
          id: 31, request_number: "PO-20261202-ABC12345", request_type: "manual_order", branch_id: 3,
          supplier_id: null, requested_by: 8, status: "draft", notes: "Save for later",
        }], []];
      }
      if (sql.startsWith("SELECT product_id, requested_quantity, unit_cost")) {
        return [[{ product_id: 12, requested_quantity: "2.000", unit_cost: "10.00" }], []];
      }
      if (sql.startsWith("INSERT INTO purchase_orders")) return [{ insertId: 91 }, []];
      if (sql.startsWith("SELECT DISTINCT u.id")) return [[{ id: 1 }], []];
      return [{ affectedRows: 1 }, []];
    });

    await expect(submitPurchaseRequest(31, cashier)).resolves.toMatchObject({
      id: 31, status: "pending_approval", purchaseOrderId: 91, orderNumber: "PO-20261202-ABC12345",
    });
    expect(executeMock.mock.calls.some(([sql]) => String(sql).startsWith("INSERT INTO purchase_order_items"))).toBe(true);
    expect(executeMock.mock.calls.some(([sql]) =>
      String(sql).includes("UPDATE purchase_requests SET status = 'pending_approval'"),
    )).toBe(true);
    expect(executeMock.mock.calls.some(([sql]) => String(sql).includes("purchase_request_notifications"))).toBe(true);
    expect(executeMock.mock.calls.some(([sql]) => /inventory|stock_movements/i.test(String(sql)))).toBe(false);
  });

  it("creates an official order on administrator approval without receiving stock", async () => {
    await expect(approvePurchaseRequest(31, { comments: "Approved" }, admin)).resolves.toMatchObject({
      id: 31, status: "ordered", purchaseOrderId: 91,
    });
    expect(executeMock.mock.calls.find(([sql]) => String(sql).startsWith("INSERT INTO purchase_orders"))?.[1])
      .toEqual(expect.arrayContaining([expect.stringMatching(/^PO-\d{8}-[A-F0-9]{8}$/)]));
    expect(executeMock.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO purchase_orders"))).toBe(true);
    expect(executeMock.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO purchase_order_items"))).toBe(true);
    expect(executeMock.mock.calls.some(([sql]) => String(sql).includes("purchase_approvals"))).toBe(true);
    expect(executeMock.mock.calls.some(([sql]) => /inventory|stock_movements/i.test(String(sql)))).toBe(false);
  });

  it("approves a submitted manual order without replacing its pending order record", async () => {
    executeMock.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT id, request_number, request_type, branch_id, supplier_id")) {
        return [[{
          id: 31, request_number: "PO-20261202-ABC12345", request_type: "manual_order", branch_id: 3,
          supplier_id: null, requested_by: 8, status: "pending_approval", notes: null,
        }], []];
      }
      if (sql.startsWith("SELECT product_id, requested_quantity, unit_cost")) {
        return [[{ product_id: 12, requested_quantity: "2.000", unit_cost: "10.00" }], []];
      }
      if (sql.startsWith("SELECT id, order_number, status FROM purchase_orders WHERE purchase_request_id")) {
        return [[{ id: 91, order_number: "PO-20261202-ABC12345", status: "pending_approval" }], []];
      }
      return [{ affectedRows: 1 }, []];
    });

    await expect(approvePurchaseRequest(31, {}, admin)).resolves.toMatchObject({
      id: 31, status: "approved", purchaseOrderId: 91, orderNumber: "PO-20261202-ABC12345",
    });
    expect(executeMock.mock.calls.some(([sql]) => String(sql).includes("UPDATE purchase_orders SET status = 'approved'"))).toBe(true);
    expect(executeMock.mock.calls.some(([sql]) => String(sql).startsWith("INSERT INTO purchase_orders"))).toBe(false);
  });

  it("prevents administrators from approving their own submissions", async () => {
    await expect(approvePurchaseRequest(31, {}, {
      ...admin, id: 8,
    })).rejects.toMatchObject({ status: 403 });
    expect(executeMock.mock.calls.some(([sql]) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(String(sql)))).toBe(false);
  });
});
