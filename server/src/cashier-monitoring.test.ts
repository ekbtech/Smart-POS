import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "./auth.js";

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

vi.mock("./db.js", () => ({
  query: queryMock,
}));

import {
  cashierMonitorFiltersSchema, cashierPresenceState, getCashierMonitoring,
} from "./cashier-monitoring.js";

const manager: AuthUser = {
  id: 1,
  name: "Store Manager",
  email: "manager@example.test",
  branchId: 3,
  roles: ["manager"],
  modules: ["cashier_monitoring"],
};

describe("cashier monitoring access and filters", () => {
  beforeEach(() => vi.clearAllMocks());

  it("requires a complete ordered date range for custom monitoring", () => {
    expect(cashierMonitorFiltersSchema.safeParse({ scope: "custom", from: "2026-02-01", to: "2026-02-04" }).success).toBe(true);
    expect(cashierMonitorFiltersSchema.safeParse({ scope: "custom", from: "2026-02-01" }).success).toBe(false);
    expect(cashierMonitorFiltersSchema.safeParse({ scope: "custom", from: "2026-02-04", to: "2026-02-01" }).success).toBe(false);
  });

  it("distinguishes active, idle, open-but-offline, offline, and closed shifts", () => {
    const now = Date.now();
    expect(cashierPresenceState({ online: true, lastActivityAt: new Date(now), shiftStatus: "open", now }))
      .toBe("active");
    expect(cashierPresenceState({
      online: true, lastActivityAt: new Date(now - 6 * 60_000), shiftStatus: "open", now,
    })).toBe("idle");
    expect(cashierPresenceState({ online: false, lastActivityAt: null, shiftStatus: "open", now }))
      .toBe("shift_open_offline");
    expect(cashierPresenceState({ online: false, lastActivityAt: null, shiftStatus: null, now }))
      .toBe("offline");
    expect(cashierPresenceState({ online: false, lastActivityAt: null, shiftStatus: "closed", now }))
      .toBe("shift_closed");
  });

  it("rejects monitoring access without the module before reading cashier data", async () => {
    await expect(getCashierMonitoring({
      ...manager, modules: [],
    }, cashierMonitorFiltersSchema.parse({ scope: "shift" }))).rejects.toMatchObject({ status: 403 });
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("omits expected drawer cash from manager monitoring responses", async () => {
    queryMock.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM users u")) return [{
        id: 8, name: "Cashier", username: "cashier", employee_number: "C-8",
        branch_id: 3, branch_name: "Main", roles: "cashier", online: 0,
        login_at: null, last_activity_at: null, shift_id: 12, shift_status: "open",
        shift_opened_at: new Date("2026-01-01T08:00:00Z"), shift_closed_at: null,
        counter_number: "Till 1", opening_cash: "10.00",
      }];
      if (sql.includes("SELECT s.cashier_id, COUNT(*)")) return [{ cashier_id: 8, transactions: 1, gross: "20.00", discounts: "0.00" }];
      if (sql.includes("SELECT s.cashier_id, sp.method")) return [{ cashier_id: 8, method: "cash", amount: "15.00" }];
      if (sql.includes("SELECT s.cashier_id, COALESCE(SUM(r.total)")) return [{ cashier_id: 8, refunds: "0.00" }];
      if (sql.includes("SELECT sh.id AS shift_id")) return [{
        shift_id: 12, cash_sales: "15.00", cash_expenses: "0.00",
        deposits: "0.00", withdrawals: "0.00", approved_expenses: "0.00",
      }];
      return [];
    });
    const filters = cashierMonitorFiltersSchema.parse({ scope: "shift" });

    const managerResult = await getCashierMonitoring(manager, filters);
    expect(managerResult.cashiers[0]).not.toHaveProperty("expectedCash");

    const adminResult = await getCashierMonitoring({ ...manager, roles: ["admin"] }, filters);
    expect(adminResult.cashiers[0]).toHaveProperty("expectedCash", "25.00");
  });
});
