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

import { addCashMovements, closeShift, getShiftCloseSummary, listShiftRecords } from "./operations.js";

const cashier: AuthUser = {
  id: 8, name: "Cashier", email: "cashier@example.test", branchId: 3, roles: ["cashier"], modules: ["shifts"],
};

describe("cashier shift workflows", () => {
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

  it("returns sales-only close summaries to cashiers and full reconciliation only to admins", async () => {
    queryMock.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM cashier_shifts")) return [{ id: 24, opening_cash: "100.00" }];
      if (sql.includes("FROM sales WHERE")) return [{ total_sales: "110.00", transaction_count: 2 }];
      if (sql.includes("FROM sale_payments")) {
        return [{ cash_sales: "80.00", card_sales: "30.00", mobile_sales: "0.00", bank_transfer_sales: "1.00", credit_sales: "2.00" }];
      }
      if (sql.includes("FROM refunds")) return [{ refunds: "5.00" }];
      if (sql.includes("FROM cash_movements")) return [{ deposits: "10.00", withdrawals: "2.00" }];
      if (sql.includes("FROM expenses")) return [{ amount: "3.00" }];
      return [];
    });

    const cashierSummary = await getShiftCloseSummary(cashier);
    expect(cashierSummary).toEqual({
      totalSales: "110.00",
      cashSales: "80.00",
      cardSales: "30.00",
      mobileMoneySales: "0.00",
      otherPaymentSales: "3.00",
      transactionCount: 2,
    });
    expect(cashierSummary).not.toHaveProperty("expectedCash");

    await expect(getShiftCloseSummary({ ...cashier, roles: ["manager"] })).resolves.toEqual(cashierSummary);
    await expect(getShiftCloseSummary({ ...cashier, roles: ["admin"] })).resolves.toMatchObject({
      ...cashierSummary,
      openingCash: "100.00",
      refunds: "5.00",
      cashIn: "10.00",
      cashOut: "2.00",
      cashExpenses: "3.00",
      expectedCash: "180.00",
    });
  });

  it("omits expected cash and difference from cashier and manager shift history", async () => {
    const row = {
      id: 24, branch_id: 3, cashier_id: 8, cashier_name: "Cashier", counter_number: "Till 1",
      opening_cash: "100.00", opening_notes: null, opened_at: new Date("2026-01-01T08:00:00Z"),
      closed_at: new Date("2026-01-01T17:00:00Z"), status: "closed", closing_expected: "180.00",
      closing_actual: "179.00", closing_notes: "Counted", closed_by_name: "Cashier",
      reviewed_by_name: "Admin", reviewed_at: new Date("2026-01-02T08:00:00Z"),
      investigation_notes: "Checked float", total_sales: "110.00", transaction_count: 2,
      cash_sales: "80.00", cash_in: "10.00", cash_out: "2.00", cash_refunds: "5.00", cash_expenses: "3.00",
    };
    queryMock.mockResolvedValue([row]);

    for (const user of [cashier, { ...cashier, roles: ["manager"] }]) {
      const { shifts } = await listShiftRecords(user);
      expect(shifts[0]).not.toHaveProperty("expectedCash");
      expect(shifts[0]).not.toHaveProperty("difference");
    }

    const { shifts } = await listShiftRecords({ ...cashier, roles: ["admin"] });
    expect(shifts[0]).toMatchObject({ expectedCash: "180.00", difference: "-1.00" });
  });

  it("stores reconciliation values but returns only a confirmation to cashiers", async () => {
    executeMock.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT id, opening_cash FROM cashier_shifts")) return [[{ id: 24, opening_cash: "100.00" }], []];
      if (sql.includes("FROM mpesa_payment_requests")) return [[], []];
      if (sql.includes("FROM sale_payments sp")) return [[{ amount: "80.00" }], []];
      if (sql.includes("FROM cash_movements")) return [[{ deposits: "10.00", withdrawals: "2.00" }], []];
      if (sql.includes("FROM expenses")) return [[{ amount: "3.00" }], []];
      if (sql.includes("FROM refunds r")) return [[{ amount: "5.00" }], []];
      return [{ affectedRows: 1 }, []];
    });

    await expect(closeShift({ actualCash: "179.00", closingNotes: "Counted" }, cashier))
      .resolves.toEqual({ id: 24, message: "Shift closed successfully." });
    const update = executeMock.mock.calls.find(([sql]) => String(sql).startsWith("UPDATE cashier_shifts"));
    expect(update?.[1]).toEqual(["180.00", "179.00", "Counted", cashier.id, 24]);
    expect(executeMock.mock.calls.some(([sql]) => String(sql).startsWith("INSERT INTO audit_logs"))).toBe(true);
  });
});
