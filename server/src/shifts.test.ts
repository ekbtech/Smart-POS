import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "./auth.js";

const { executeMock, queryMock, withTransactionMock } = vi.hoisted(() => ({
  executeMock: vi.fn(),
  queryMock: vi.fn(),
  withTransactionMock: vi.fn(),
}));

vi.mock("./db.js", () => ({
  query: queryMock,
  withTransaction: withTransactionMock,
}));

import { addCashMovements, getShiftCloseSummary } from "./operations.js";

const cashier: AuthUser = {
  id: 8, name: "Cashier", email: "cashier@example.test", branchId: 3, roles: ["cashier"], modules: ["shifts"],
};

describe("cashier shift cash movements", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    let insertId = 0;
    executeMock.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT id FROM cashier_shifts")) return [[{ id: 24 }], []];
      if (sql.startsWith("INSERT INTO cash_movements")) return [{ insertId: ++insertId }, []];
      return [{ affectedRows: 1 }, []];
    });
    withTransactionMock.mockImplementation(async (work) => work({ execute: executeMock } as never));
  });

  it("persists every movement and its audit record in one transaction", async () => {
    await expect(addCashMovements({
      items: [
        { type: "deposit", amount: "20.00", description: "Float top-up", reference: "REF-1" },
        { type: "withdrawal", amount: "5.00", description: "Petty cash" },
      ],
    }, cashier)).resolves.toMatchObject({
      shiftId: 24,
      movements: [{ id: 1, type: "deposit" }, { id: 2, type: "withdrawal" }],
    });

    expect(withTransactionMock).toHaveBeenCalledTimes(1);
    expect(executeMock.mock.calls.filter(([sql]) => String(sql).startsWith("INSERT INTO cash_movements"))).toHaveLength(2);
    expect(executeMock.mock.calls.filter(([sql]) => String(sql).startsWith("INSERT INTO audit_logs"))).toHaveLength(2);
    expect(executeMock.mock.calls[1]?.[1]).toEqual([24, "deposit", "20.00", "Float top-up", "REF-1", cashier.id]);
  });

  it("does not save movements when there is no active shift", async () => {
    executeMock.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT id FROM cashier_shifts")) return [[], []];
      return [{ affectedRows: 1 }, []];
    });

    await expect(addCashMovements({
      items: [{ type: "deposit", amount: "20.00", description: "Float top-up" }],
    }, cashier)).rejects.toMatchObject({ status: 409 });
    expect(executeMock.mock.calls.some(([sql]) => String(sql).startsWith("INSERT INTO cash_movements"))).toBe(false);
  });

  it("calculates reconciliation from database row arrays", async () => {
    queryMock.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM cashier_shifts")) return [{ id: 24, opening_cash: "100.00" }];
      if (sql.includes("FROM sales WHERE")) return [{ total_sales: "110.00", transaction_count: 2 }];
      if (sql.includes("FROM sale_payments")) {
        return [{ cash_sales: "80.00", card_sales: "30.00", mobile_sales: "0.00", bank_transfer_sales: "0.00" }];
      }
      if (sql.includes("FROM refunds")) return [{ refunds: "5.00" }];
      if (sql.includes("FROM cash_movements")) return [{ deposits: "10.00", withdrawals: "2.00" }];
      if (sql.includes("FROM expenses")) return [{ amount: "3.00" }];
      return [];
    });

    await expect(getShiftCloseSummary(cashier)).resolves.toMatchObject({
      totalSales: "110.00",
      cashSales: "80.00",
      refunds: "5.00",
      cashIn: "10.00",
      cashOut: "2.00",
      cashExpenses: "3.00",
      expectedCash: "180.00",
    });
  });
});
