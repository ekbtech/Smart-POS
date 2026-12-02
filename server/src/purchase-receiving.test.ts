import { createHash } from "node:crypto";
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

import { receivePurchaseOrder } from "./operations.js";

const admin: AuthUser = {
  id: 1, name: "Admin", email: "admin@example.test", branchId: 2, roles: ["admin"], modules: ["purchases", "stock_receiving"],
};
const input = {
  idempotencyKey: "receipt-retry-key",
  items: [{ purchaseOrderItemId: 4, quantity: "1.000" }],
};
const inputHash = createHash("sha256").update(JSON.stringify({
  reference: null,
  items: [{
    purchaseOrderItemId: 4, quantity: "1.000", batchCode: null, expiryDate: null,
  }],
})).digest("hex");

describe("purchase receipt idempotency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    withTransactionMock.mockImplementation(async (work) => work({ execute: executeMock } as never));
    executeMock.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT purchase_request_id FROM purchase_orders")) {
        return [[{ purchase_request_id: null }], []];
      }
      if (sql.startsWith("SELECT id, status, branch_id, order_number, purchase_request_id FROM purchase_orders")) {
        return [[{
          id: 2, status: "fully_received", branch_id: 2, order_number: "PO-002", purchase_request_id: null,
        }], []];
      }
      if (sql.startsWith("SELECT id, reference, payload_hash FROM goods_received_notes")) {
        return [[{ id: 73, reference: "GRN-73", payload_hash: inputHash }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
  });

  it("returns the original receipt for a matching retry without adding stock again", async () => {
    await expect(receivePurchaseOrder(2, input, admin)).resolves.toEqual({
      id: 73, reference: "GRN-73", orderStatus: "fully_received",
    });
    expect(executeMock.mock.calls.some(([sql]) => /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(String(sql)))).toBe(false);
  });

  it("rejects reuse of a receipt key with changed quantities", async () => {
    executeMock.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT purchase_request_id FROM purchase_orders")) {
        return [[{ purchase_request_id: null }], []];
      }
      if (sql.startsWith("SELECT id, status, branch_id, order_number, purchase_request_id FROM purchase_orders")) {
        return [[{
          id: 2, status: "partially_received", branch_id: 2, order_number: "PO-002", purchase_request_id: null,
        }], []];
      }
      if (sql.startsWith("SELECT id, reference, payload_hash FROM goods_received_notes")) {
        return [[{ id: 73, reference: "GRN-73", payload_hash: inputHash }], []];
      }
      return [{ affectedRows: 1 }, []];
    });

    await expect(receivePurchaseOrder(2, {
      ...input, items: [{ purchaseOrderItemId: 4, quantity: "2.000" }],
    }, admin)).rejects.toMatchObject({ status: 409 });
    expect(executeMock.mock.calls.some(([sql]) => /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(String(sql)))).toBe(false);
  });
});
