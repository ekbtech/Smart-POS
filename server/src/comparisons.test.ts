import { describe, expect, it, vi } from "vitest";
import { getReportComparison, parseComparisonFilters } from "./comparisons.js";
import { HttpError } from "./errors.js";
import { query } from "./db.js";

vi.mock("./db.js", () => ({ query: vi.fn() }));

const validFilters = {
  type: "sales",
  from: "2026-03-01",
  to: "2026-03-31",
  previousFrom: "2026-01-29",
  previousTo: "2026-02-28",
};

describe("report comparison filters", () => {
  it("accepts supported comparison types and optional filters", () => {
    expect(parseComparisonFilters({
      ...validFilters,
      type: "products",
      branchId: "4",
      categoryId: "7",
      cashierId: "12",
    })).toEqual({
      ...validFilters,
      type: "products",
      branchId: 4,
      categoryId: 7,
      cashierId: 12,
    });
  });

  it("rejects unsupported types, malformed dates, and invalid identifiers", () => {
    expect(() => parseComparisonFilters({ ...validFilters, type: "customers" })).toThrow(HttpError);
    expect(() => parseComparisonFilters({ ...validFilters, from: "2026-02-30" })).toThrow(HttpError);
    expect(() => parseComparisonFilters({ ...validFilters, branchId: "0" })).toThrow(HttpError);
  });

  it("rejects reversed and overlong current or previous date ranges", () => {
    expect(() => parseComparisonFilters({ ...validFilters, from: "2026-04-01" })).toThrow(HttpError);
    expect(() => parseComparisonFilters({
      ...validFilters,
      previousFrom: "2025-01-01",
      previousTo: "2026-01-02",
    })).toThrow(HttpError);
  });

  it("denies users from comparing a branch outside their assigned scope", async () => {
    vi.mocked(query).mockResolvedValueOnce([{ branch_id: 1 }] as never);
    await expect(getReportComparison({
      id: 8, name: "Manager", email: "manager@example.test", branchId: 1, roles: ["manager"],
    }, parseComparisonFilters({ ...validFilters, branchId: 2 }))).rejects.toMatchObject({ status: 403 });
  });
});
