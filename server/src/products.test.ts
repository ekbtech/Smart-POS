import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "./auth.js";

const { executeMock, withTransactionMock } = vi.hoisted(() => ({
  executeMock: vi.fn(),
  withTransactionMock: vi.fn(),
}));

vi.mock("./db.js", () => ({ pool: { execute: executeMock }, withTransaction: withTransactionMock }));

import { deleteProduct, inactiveProductImportSchema, productSchema, restoreDeletedProduct } from "./products.js";

describe("product registration validation", () => {
  it("accepts a weighted product with an opening balance", () => {
    const result = productSchema.safeParse({
      sku: "PROD-007",
      barcode: "",
      name: "Ripe bananas",
      brand: "Example Farm",
      packageSize: "1 kg",
      description: "Locally grown ripe bananas.",
      category: "Fresh produce",
      unit: "kg",
      sellingPrice: "180.00",
      taxRate: "0",
      reorderLevel: "5.000",
      openingStock: "12.500",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.barcode).toBeNull();
      expect(result.data.brand).toBe("Example Farm");
      expect(result.data.packageSize).toBe("1 kg");
      expect(result.data.description).toBe("Locally grown ripe bananas.");
    }
  });

  it("rejects unsafe SKUs and tax rates over 100 percent", () => {
    const result = productSchema.safeParse({
      sku: "SKU<script>",
      name: "Example item",
      category: "General",
      unit: "piece",
      sellingPrice: "20.00",
      taxRate: "100.01",
      reorderLevel: "0",
      openingStock: "0",
    });
    expect(result.success).toBe(false);
  });

  it("accepts zero-priced imports only when explicitly inactive and preserves bookshop units", () => {
    const result = inactiveProductImportSchema.safeParse({
      sku: "BOOK-001",
      barcode: "",
      name: "Exercise Book",
      category: "Stationery",
      unit: "book",
      sellingPrice: "0",
      taxRate: "0",
      reorderLevel: "0",
      openingStock: "0",
      isActive: false,
    });

    expect(result.success).toBe(true);
    expect(productSchema.safeParse({
      sku: "BOOK-002",
      name: "Exercise Book",
      category: "Stationery",
      unit: "book",
      sellingPrice: "0",
      taxRate: "0",
      reorderLevel: "0",
      openingStock: "0",
    }).success).toBe(false);
    expect(inactiveProductImportSchema.safeParse({
      sku: "BOOK-003",
      name: "Exercise Book",
      category: "Stationery",
      unit: "pack",
      sellingPrice: "0",
      taxRate: "0",
      reorderLevel: "0",
      openingStock: "0",
      isActive: false,
    }).success).toBe(true);
  });
});

describe("product recycle bin", () => {
  const admin: AuthUser = {
    id: 1, name: "Admin", email: "admin@example.test", branchId: 1, roles: ["admin"],
  };
  const manager: AuthUser = {
    id: 2, name: "Manager", email: "manager@example.test", branchId: 1, roles: ["manager"],
  };
  let stock: string;
  let history: number;
  let pending: boolean;
  let canRestore: number;

  beforeEach(() => {
    vi.clearAllMocks();
    stock = "4";
    history = 1;
    pending = false;
    canRestore = 1;
    executeMock.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT id, sku, name, is_active, deleted_at FROM products")) {
        return [[{ id: 9, sku: "BANANA", name: "Bananas", is_active: 1, deleted_at: null }], []];
      }
      if (sql.startsWith("SELECT on_hand, reserved FROM inventory")) {
        return [[{ on_hand: stock, reserved: "0" }], []];
      }
      if (sql.includes("AS has_history")) return [[{ has_history: history }], []];
      if (sql.startsWith("SELECT id FROM mpesa_payment_requests")) return [pending ? [{ id: "payment-1" }] : [], []];
      if (sql.startsWith("SELECT id FROM offline_sale_sync")
        || sql.startsWith("SELECT s.id FROM sales")
        || sql.startsWith("SELECT poi.id FROM purchase_order_items")
        || sql.startsWith("SELECT ti.id FROM inventory_transfer_items")
        || sql.startsWith("SELECT sti.id FROM stock_take_items")
        || sql.startsWith("SELECT id FROM held_sales")) return [[], []];
      if (sql.startsWith("SELECT id, sku, name,") && sql.includes("AS can_restore")) {
        return [[{ id: 9, sku: "BANANA", name: "Bananas", can_restore: canRestore }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    withTransactionMock.mockImplementation(async (work) => work({ execute: executeMock } as never));
  });

  it("allows administrators to move products with stock and history into the bin", async () => {
    await expect(deleteProduct(9, admin)).resolves.toEqual({ id: 9, deleted: true });

    expect(executeMock).toHaveBeenCalledWith(
      expect.stringContaining("deleted_at = UTC_TIMESTAMP(3)"),
      [admin.id, true, 9],
    );
    expect(executeMock).toHaveBeenCalledWith(
      expect.stringContaining("'product.deleted'"),
      [admin.id, "9", JSON.stringify({ sku: "BANANA", name: "Bananas" })],
    );
  });

  it("keeps the previous history restriction for non-administrator deletion", async () => {
    await expect(deleteProduct(9, manager)).rejects.toMatchObject({ status: 409 });
    expect(executeMock.mock.calls.some(([sql]) => String(sql).includes("deleted_at = UTC_TIMESTAMP(3)"))).toBe(false);
  });

  it("blocks deletion while a payment is pending", async () => {
    pending = true;

    await expect(deleteProduct(9, admin)).rejects.toMatchObject({ status: 409 });
    expect(executeMock.mock.calls.some(([sql]) => String(sql).includes("deleted_at = UTC_TIMESTAMP(3)"))).toBe(false);
  });

  it("restores a product without losing its retained history", async () => {
    await expect(restoreDeletedProduct(9, admin)).resolves.toEqual({ id: 9, restored: true });
    expect(executeMock).toHaveBeenCalledWith(
      expect.stringContaining("is_active = COALESCE(deleted_was_active, FALSE)"),
      [9],
    );
  });

  it("does not restore a product after its retention period expires", async () => {
    canRestore = 0;

    await expect(restoreDeletedProduct(9, admin)).rejects.toMatchObject({ status: 410 });
    expect(executeMock.mock.calls.some(([sql]) => String(sql).includes("SET deleted_at = NULL"))).toBe(false);
  });
});
