import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "./auth.js";
import {
  dailyEvaluationQuerySchema, deleteBranch, getDailyEvaluation, listElectronicReceipts, offlineSyncSchema,
} from "./enterprise.js";

const { executeMock, transactionMock, transactionExecuteMock } = vi.hoisted(() => ({
  executeMock: vi.fn(),
  transactionMock: vi.fn(),
  transactionExecuteMock: vi.fn(),
}));

vi.mock("./db.js", () => ({
  pool: { execute: executeMock },
  withTransaction: transactionMock,
}));

const user = {
  id: 1,
  name: "Manager",
  email: "manager@example.com",
  branchId: 1,
  roles: ["manager"],
};

describe("daily evaluation access and filters", () => {
  it("accepts ISO dates and positive branch IDs", () => {
    expect(dailyEvaluationQuerySchema.safeParse({ date: "2025-03-08", branchId: "2" }).success).toBe(true);
    expect(dailyEvaluationQuerySchema.safeParse({ date: "2025-02-30" }).success).toBe(false);
    expect(dailyEvaluationQuerySchema.safeParse({ date: "2025-03-08", branchId: "0" }).success).toBe(false);
  });

  describe("offline POS sale customer association", () => {
    const sale = {
      offlineId: "offline-sale-00000001",
      items: [{ productId: 1, quantity: "1" }],
      payments: [{ method: "cash", amount: "10.00" }],
      recordedAt: "2026-01-01T10:00:00.000Z",
    };

    it("accepts an optional customer ID and rejects invalid customer IDs", () => {
      expect(offlineSyncSchema.safeParse({ ...sale, customerId: 3 }).success).toBe(true);
      expect(offlineSyncSchema.safeParse(sale).success).toBe(true);
      expect(offlineSyncSchema.safeParse({ ...sale, customerId: 0 }).success).toBe(false);
    });
  });

  it("rejects users without an authorized evaluation role", async () => {
    await expect(getDailyEvaluation({ ...user, roles: ["cashier"] }, "2025-03-08"))
      .rejects.toMatchObject({ status: 403 });
  });

  it("rejects impossible dates before querying the database", async () => {
    await expect(getDailyEvaluation(user, "2025-02-30"))
      .rejects.toMatchObject({ status: 400 });
  });
});

const cashier: AuthUser = {
  id: 12,
  name: "Riley Cashier",
  email: "riley@example.test",
  branchId: 3,
  roles: ["cashier"],
  modules: ["receipts", "transaction_own"],
};

describe("electronic receipt access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executeMock.mockResolvedValueOnce([[]]);
  });

  it("limits cashier receipts to their authenticated account and branch", async () => {
    await listElectronicReceipts(cashier);

    const [sql, parameters] = executeMock.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("er.branch_id=?");
    expect(sql).toContain("s.cashier_id=?");
    expect(parameters).toEqual([3, 12]);
  });

  it("allows all-transaction permission to see other cashiers in the assigned branch", async () => {
    await listElectronicReceipts({
      ...cashier,
      modules: [...(cashier.modules ?? []), "transaction_all"],
    });

    const [sql, parameters] = executeMock.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("er.branch_id=?");
    expect(sql).not.toContain("s.cashier_id=?");
    expect(parameters).toEqual([3]);
  });

  it("rejects users without transaction-history visibility", async () => {
    await expect(listElectronicReceipts({ ...cashier, modules: ["receipts"] }))
      .rejects.toMatchObject({ status: 403 });
    expect(executeMock).not.toHaveBeenCalled();
  });
});

const admin: AuthUser = {
  id: 2,
  name: "Administrator",
  email: "admin@example.test",
  branchId: 1,
  roles: ["admin"],
  modules: ["branches"],
};

describe("branch deletion safeguards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transactionMock.mockImplementation(async (work) => work({ execute: transactionExecuteMock } as never));
  });

  it("requires an administrator before starting a transaction", async () => {
    await expect(deleteBranch(2, user as AuthUser)).rejects.toMatchObject({ status: 403 });
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it("protects the main branch", async () => {
    transactionExecuteMock.mockResolvedValueOnce([[{ id: 1, name: "Main Branch", code: "MAIN" }]]);

    await expect(deleteBranch(1, admin)).rejects.toMatchObject({ status: 409 });
    expect(transactionExecuteMock).toHaveBeenCalledTimes(1);
  });

  it("refuses deletion when linked records exist", async () => {
    transactionExecuteMock
      .mockResolvedValueOnce([[{ id: 2, name: "West Branch", code: "WEST" }]])
      .mockResolvedValueOnce([[{ TABLE_NAME: "sales", COLUMN_NAME: "branch_id" }]])
      .mockResolvedValueOnce([[{ found: 1 }]]);

    await expect(deleteBranch(2, admin)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("sales"),
    });
    expect(transactionExecuteMock).toHaveBeenCalledTimes(3);
  });

  it("audits and deletes an unreferenced non-default branch", async () => {
    transactionExecuteMock
      .mockResolvedValueOnce([[{ id: 2, name: "West Branch", code: "WEST" }]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[]]);

    await expect(deleteBranch(2, admin)).resolves.toEqual({ id: 2, deleted: true });
    expect(transactionExecuteMock).toHaveBeenCalledTimes(4);
    expect(transactionExecuteMock.mock.calls[2]?.[0]).toContain("'branch.deleted'");
    expect(transactionExecuteMock.mock.calls[3]?.[0]).toBe("DELETE FROM branches WHERE id=?");
  });
});
