import { z } from "zod";
import type { PoolConnection } from "mysql2/promise";
import { pool, withTransaction } from "./db.js";
import type { AuthUser } from "./auth.js";
import { HttpError } from "./errors.js";

const decimal = (maxIntegerDigits: number, maxFractionDigits: number) =>
  new RegExp(`^\\d{1,${maxIntegerDigits}}(\\.\\d{1,${maxFractionDigits}})?$`);
const productMoney = z.string().regex(decimal(10, 2)).refine((value) => Number(value) > 0, "Price must be greater than zero.");
const productUnit = z.enum(["piece", "pack", "packet", "carton", "kg", "g", "litre", "ml", "block", "book", "box", "ream", "roll", "set"]);
const productQuantity = z.string().regex(decimal(9, 3)).refine((value) => Number(value) >= 0, "Quantity cannot be negative.");

export const productSchema = z.object({
  sku: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/),
  barcode: z.string().trim().max(64).optional().transform((value) => value || null),
  name: z.string().trim().min(2).max(180),
  brand: z.string().trim().max(120).optional().transform((value) => value || null),
  packageSize: z.string().trim().max(80).optional().transform((value) => value || null),
  description: z.string().trim().max(2000).optional().transform((value) => value || null),
  category: z.string().trim().min(2).max(100),
  unit: productUnit,
  sellingPrice: productMoney,
  purchasePrice: z.union([z.string().regex(decimal(10, 2)), z.literal("")]).optional(),
  taxRate: z.string().regex(decimal(3, 2)).refine((value) => Number(value) <= 100, "Tax rate must be between 0 and 100."),
  reorderLevel: productQuantity,
  openingStock: productQuantity.default("0"),
}).strict();

export type NewProduct = z.infer<typeof productSchema>;

export const inactiveProductImportSchema = productSchema.extend({
  unit: productUnit,
  sellingPrice: z.literal("0"),
  isActive: z.literal(false),
}).strict();

export const updateProductSchema = z.object({
  sku: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/).optional(),
  barcode: z.union([z.string().trim().max(64), z.null()]).optional(),
  name: z.string().trim().min(2).max(180).optional(),
  brand: z.union([z.string().trim().max(120), z.null()]).optional(),
  packageSize: z.union([z.string().trim().max(80), z.null()]).optional(),
  description: z.union([z.string().trim().max(2000), z.null()]).optional(),
  category: z.string().trim().min(2).max(100).optional(),
  unit: productUnit.optional(),
  sellingPrice: productMoney.optional(),
  purchasePrice: z.union([z.string().regex(decimal(10, 2)), z.null()]).optional(),
  taxRate: z.string().regex(decimal(3, 2)).refine((value) => Number(value) <= 100).optional(),
  reorderLevel: productQuantity.optional(),
  isActive: z.boolean().optional(),
  priceChangeReason: z.string().trim().min(2).max(500).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Provide at least one product field to update.");

export async function registerProduct(input: NewProduct, user: AuthUser, isActive = true) {
  try {
    return await withTransaction(async (connection) => {
      await connection.execute("INSERT IGNORE INTO categories (name) VALUES (?)", [input.category]);
      const [categoryRows] = await connection.execute<Array<{ id: number } & import("mysql2").RowDataPacket>>(
        "SELECT id FROM categories WHERE name = ?",
        [input.category],
      );
      if (!categoryRows[0]) throw new Error("The requested product category could not be created.");
      const [result] = await connection.execute(
        `INSERT INTO products
         (category_id, sku, barcode, name, brand, package_size, description, unit, selling_price, purchase_price, tax_rate, reorder_level, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          categoryRows[0].id, input.sku, input.barcode, input.name, input.brand, input.packageSize, input.description, input.unit,
          input.sellingPrice, input.purchasePrice || null, input.taxRate, input.reorderLevel, isActive,
        ],
      );
      const productId = (result as { insertId: number }).insertId;
      const openingStock = Number(input.openingStock);
      await connection.execute(
        "INSERT INTO inventory (branch_id, product_id, on_hand, reserved) VALUES (?, ?, ?, 0)",
        [user.branchId, productId, input.openingStock],
      );
      if (openingStock > 0) {
        await connection.execute(
          "INSERT INTO inventory_batches (branch_id, product_id, batch_code, quantity_received, quantity_remaining) VALUES (?, ?, ?, ?, ?)",
          [user.branchId, productId, `OPEN-${input.sku}`, input.openingStock, input.openingStock],
        );
        if (input.purchasePrice) {
          await connection.execute(
            "UPDATE inventory_batches SET unit_cost = ? WHERE branch_id = ? AND product_id = ? AND batch_code = ?",
            [input.purchasePrice, user.branchId, productId, `OPEN-${input.sku}`],
          );
        }
        await connection.execute(
          `INSERT INTO stock_movements (branch_id, product_id, movement_type, quantity, reference, created_by)
           VALUES (?, ?, 'opening', ?, ?, ?)`,
          [user.branchId, productId, input.openingStock, `OPEN:${input.sku}`, user.id],
        );
      }
      await connection.execute(
        "INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details) VALUES (?, 'product.created', 'product', ?, ?)",
        [user.id, String(productId), JSON.stringify({ sku: input.sku, name: input.name, openingStock: input.openingStock })],
      );
      return { id: productId, sku: input.sku, name: input.name, openingStock: input.openingStock, isActive };
    });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ER_DUP_ENTRY") {
      throw new HttpError(409, "That SKU or barcode is already assigned to a product.");
    }
    throw error;
  }
}

export async function updateProduct(id: number, input: z.infer<typeof updateProductSchema>, user: AuthUser) {
  try {
    return await withTransaction(async (connection) => {
      const [products] = await connection.execute<Array<{
        id: number; is_active: number; purchase_price: string | null; selling_price: string;
      } & import("mysql2").RowDataPacket>>(
        "SELECT id, is_active, purchase_price, selling_price FROM products WHERE id = ? AND deleted_at IS NULL FOR UPDATE",
        [id],
      );
      if (!products[0]) throw new HttpError(404, "Product not found.");
      const nextSellingPrice = input.sellingPrice ?? products[0].selling_price;
      if (input.isActive === true && Number(nextSellingPrice) <= 0) {
        throw new HttpError(409, "Set a positive selling price before activating this product.");
      }
      if (input.isActive === false && products[0].is_active) {
        const [inventory] = await connection.execute<Array<{ on_hand: string; reserved: string } & import("mysql2").RowDataPacket>>(
          "SELECT COALESCE(on_hand, 0) AS on_hand, COALESCE(reserved, 0) AS reserved FROM inventory WHERE product_id = ? FOR UPDATE",
          [id],
        );
        if (inventory.some((row) => Number(row.on_hand) > 0 || Number(row.reserved) > 0)) {
          throw new HttpError(409, "A product with on-hand or reserved stock cannot be archived.");
        }
        const [orders] = await connection.execute<Array<{ id: number } & import("mysql2").RowDataPacket>>(
          `SELECT poi.id FROM purchase_order_items poi
           JOIN purchase_orders po ON po.id = poi.purchase_order_id
           WHERE poi.product_id = ? AND po.status IN ('draft', 'pending_approval', 'approved', 'ordered', 'partially_received')
           LIMIT 1`,
          [id],
        );
        if (orders[0]) throw new HttpError(409, "A product on an open purchase order cannot be archived.");
        const [requests] = await connection.execute<Array<{ id: number } & import("mysql2").RowDataPacket>>(
          `SELECT pri.id FROM purchase_request_items pri
           JOIN purchase_requests pr ON pr.id = pri.request_id
           WHERE pri.product_id = ? AND pr.status IN ('draft', 'pending_approval', 'approved', 'ordered', 'partially_received')
           LIMIT 1 FOR UPDATE`,
          [id],
        );
        if (requests[0]) throw new HttpError(409, "A product on an open purchase request cannot be archived.");
      }

      let categoryId: number | undefined;
      if (input.category !== undefined) {
        await connection.execute("INSERT IGNORE INTO categories (name) VALUES (?)", [input.category]);
        const [categories] = await connection.execute<Array<{ id: number } & import("mysql2").RowDataPacket>>(
          "SELECT id FROM categories WHERE name = ?",
          [input.category],
        );
        if (!categories[0]) throw new Error("The requested product category could not be saved.");
        categoryId = categories[0].id;
      }
      const columns: Record<string, string> = {
        sku: "sku", barcode: "barcode", name: "name", brand: "brand", packageSize: "package_size", description: "description",
        unit: "unit", sellingPrice: "selling_price",
        purchasePrice: "purchase_price", taxRate: "tax_rate", reorderLevel: "reorder_level", isActive: "is_active",
      };
      const values: Array<string | number | boolean | null> = [];
      const sets: string[] = [];
      for (const [key, column] of Object.entries(columns)) {
        const value = input[key as keyof typeof input];
        if (value !== undefined) {
          sets.push(`${column} = ?`);
          values.push(key === "isActive" ? value as boolean : value as string | null);
        }
      }
      if (categoryId !== undefined) {
        sets.push("category_id = ?");
        values.push(categoryId);
      }
      const priceChanged = (input.sellingPrice !== undefined && input.sellingPrice !== products[0].selling_price)
        || (input.purchasePrice !== undefined && (input.purchasePrice ?? null) !== (products[0].purchase_price ?? null));
      if (priceChanged) {
        await connection.execute(
          `INSERT INTO product_price_history
             (product_id, branch_id, changed_by, previous_buying_price, new_buying_price,
              previous_selling_price, new_selling_price, reason)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id, user.branchId, user.id,
            products[0].purchase_price, input.purchasePrice ?? products[0].purchase_price,
            products[0].selling_price, input.sellingPrice ?? products[0].selling_price,
            input.priceChangeReason ?? "Product price updated",
          ],
        );
      }
      if (sets.length) {
        await connection.execute(`UPDATE products SET ${sets.join(", ")} WHERE id = ?`, [...values, id]);
      }
      await connection.execute(
        "INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details) VALUES (?, ?, 'product', ?, ?)",
        [user.id, input.isActive === false ? "product.archived" : "product.updated", String(id), JSON.stringify(input)],
      );
      return { id, updated: true, isActive: input.isActive ?? Boolean(products[0].is_active) };
    });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ER_DUP_ENTRY") {
      throw new HttpError(409, "That SKU or barcode is already assigned to a product.");
    }
    throw error;
  }
}

const RECYCLE_RETENTION_DAYS = 30;
const DELETE_BATCH_SIZE = 500;

async function assertNoOpenProductWork(connection: PoolConnection, id: number): Promise<void> {
  const [pendingPayments] = await connection.execute<Array<{ id: string } & import("mysql2").RowDataPacket>>(
    `SELECT id FROM mpesa_payment_requests
     WHERE JSON_CONTAINS(reservations, JSON_OBJECT('productId', ?))
       AND status IN ('created', 'requesting', 'pending', 'verifying', 'paid_pending_confirmation', 'confirming', 'unknown')
     LIMIT 1 FOR UPDATE`,
    [id],
  );
  if (pendingPayments[0]) throw new HttpError(409, "Resolve the pending M-Pesa payment before deleting this product.");

  const [syncingSales] = await connection.execute<Array<{ id: number } & import("mysql2").RowDataPacket>>(
    `SELECT id FROM offline_sale_sync
     WHERE JSON_CONTAINS(payload, JSON_OBJECT('productId', ?), '$.items')
       AND status IN ('pending', 'syncing')
     LIMIT 1 FOR UPDATE`,
    [id],
  );
  if (syncingSales[0]) throw new HttpError(409, "Resolve the pending offline sale before deleting this product.");

  const [pendingSales] = await connection.execute<Array<{ id: number } & import("mysql2").RowDataPacket>>(
    `SELECT s.id FROM sales s
     JOIN sale_items si ON si.sale_id = s.id
     WHERE si.product_id = ? AND s.status = 'pending_payment'
     LIMIT 1 FOR UPDATE`,
    [id],
  );
  if (pendingSales[0]) throw new HttpError(409, "Resolve pending sales and payments before deleting this product.");

  const [openOrders] = await connection.execute<Array<{ id: number } & import("mysql2").RowDataPacket>>(
    `SELECT poi.id FROM purchase_order_items poi
     JOIN purchase_orders po ON po.id = poi.purchase_order_id
     WHERE poi.product_id = ? AND po.status IN ('draft', 'pending_approval', 'approved', 'ordered', 'partially_received')
     LIMIT 1 FOR UPDATE`,
    [id],
  );
  if (openOrders[0]) throw new HttpError(409, "Complete or cancel open purchase orders before deleting this product.");

  const [openRequests] = await connection.execute<Array<{ id: number } & import("mysql2").RowDataPacket>>(
    `SELECT pri.id FROM purchase_request_items pri
     JOIN purchase_requests pr ON pr.id = pri.request_id
     WHERE pri.product_id = ? AND pr.status IN ('draft', 'pending_approval', 'approved', 'ordered', 'partially_received')
     LIMIT 1 FOR UPDATE`,
    [id],
  );
  if (openRequests[0]) throw new HttpError(409, "Complete or cancel open purchase requests before deleting this product.");

  const [openTransfers] = await connection.execute<Array<{ id: number } & import("mysql2").RowDataPacket>>(
    `SELECT ti.id FROM inventory_transfer_items ti
     JOIN inventory_transfers t ON t.id = ti.transfer_id
     WHERE ti.product_id = ? AND t.status IN ('draft', 'in_transit')
     LIMIT 1 FOR UPDATE`,
    [id],
  );
  if (openTransfers[0]) throw new HttpError(409, "Complete or cancel open inventory transfers before deleting this product.");

  const [openStockTakes] = await connection.execute<Array<{ id: number } & import("mysql2").RowDataPacket>>(
    `SELECT sti.id FROM stock_take_items sti
     JOIN stock_takes st ON st.id = sti.stock_take_id
     WHERE sti.product_id = ? AND st.status = 'draft'
     LIMIT 1 FOR UPDATE`,
    [id],
  );
  if (openStockTakes[0]) throw new HttpError(409, "Complete or cancel the open stock take before deleting this product.");

  const [heldSales] = await connection.execute<Array<{ id: number } & import("mysql2").RowDataPacket>>(
    `SELECT id FROM held_sales
     WHERE JSON_CONTAINS(cart, JSON_OBJECT('productId', ?))
     LIMIT 1 FOR UPDATE`,
    [id],
  );
  if (heldSales[0]) throw new HttpError(409, "Retrieve or remove held sales containing this product before deleting it.");
}

async function hasProductHistory(connection: PoolConnection, id: number): Promise<boolean> {
  const [rows] = await connection.execute<Array<{ has_history: number } & import("mysql2").RowDataPacket>>(
    `SELECT
       EXISTS(SELECT 1 FROM sale_items WHERE product_id = ?) OR
       EXISTS(SELECT 1 FROM stock_movements WHERE product_id = ?) OR
       EXISTS(SELECT 1 FROM purchase_order_items WHERE product_id = ?) OR
       EXISTS(SELECT 1 FROM goods_received_items WHERE product_id = ?) OR
       EXISTS(SELECT 1 FROM inventory_batches WHERE product_id = ?) OR
       EXISTS(SELECT 1 FROM stock_take_items WHERE product_id = ?) OR
       EXISTS(SELECT 1 FROM inventory_transfer_items WHERE product_id = ?) OR
       EXISTS(SELECT 1 FROM refund_items WHERE product_id = ?) OR
       EXISTS(SELECT 1 FROM purchase_request_items WHERE product_id = ?) OR
       EXISTS(SELECT 1 FROM product_price_history WHERE product_id = ?) AS has_history`,
    Array.from({ length: 10 }, () => id),
  );
  return Boolean(rows[0]?.has_history);
}

async function purgeProductHistory(connection: PoolConnection, id: number): Promise<number> {
  const [saleRows] = await connection.execute<Array<{ sale_id: number } & import("mysql2").RowDataPacket>>(
    "SELECT sale_id FROM sale_items WHERE product_id = ? FOR UPDATE",
    [id],
  );
  const saleIds = [...new Set(saleRows.map((row) => Number(row.sale_id)))];

  for (let offset = 0; offset < saleIds.length; offset += DELETE_BATCH_SIZE) {
    const batch = saleIds.slice(offset, offset + DELETE_BATCH_SIZE);
    const placeholders = batch.map(() => "?").join(", ");
    const saleFilter = `IN (${placeholders})`;

    await connection.execute(
      `DELETE FROM mpesa_c2b_payments
       WHERE payment_request_id IN (SELECT id FROM mpesa_payment_requests WHERE sale_id ${saleFilter})`,
      batch,
    );
    await connection.execute(
      `DELETE FROM mpesa_callback_events
       WHERE checkout_request_id IN (
         SELECT checkout_request_id FROM mpesa_payment_requests WHERE sale_id ${saleFilter}
       )`,
      batch,
    );
    await connection.execute(`DELETE FROM mpesa_payment_requests WHERE sale_id ${saleFilter}`, batch);
    await connection.execute(`DELETE FROM bank_transfer_verifications WHERE sale_id ${saleFilter}`, batch);
    await connection.execute(`DELETE FROM offline_sale_sync WHERE sale_id ${saleFilter}`, batch);
    await connection.execute(`DELETE FROM notifications WHERE sale_id ${saleFilter}`, batch);
    await connection.execute(`DELETE FROM electronic_receipts WHERE sale_id ${saleFilter}`, batch);
    await connection.execute(`DELETE FROM sale_payments WHERE sale_id ${saleFilter}`, batch);
    await connection.execute(
      `DELETE FROM refund_items
       WHERE refund_id IN (SELECT id FROM refunds WHERE sale_id ${saleFilter})`,
      batch,
    );
    await connection.execute(`DELETE FROM refunds WHERE sale_id ${saleFilter}`, batch);
    await connection.execute(`DELETE FROM stock_movements WHERE sale_id ${saleFilter}`, batch);
    await connection.execute(
      `DELETE FROM sale_item_batches
       WHERE sale_item_id IN (SELECT id FROM sale_items WHERE sale_id ${saleFilter})`,
      batch,
    );
    await connection.execute(`DELETE FROM sale_items WHERE sale_id ${saleFilter}`, batch);
    await connection.execute(`DELETE FROM sales WHERE id ${saleFilter}`, batch);
  }

  await connection.execute(
    `DELETE FROM mpesa_c2b_payments
     WHERE payment_request_id IN (
       SELECT id FROM mpesa_payment_requests
       WHERE JSON_CONTAINS(reservations, JSON_OBJECT('productId', ?))
     )`,
    [id],
  );
  await connection.execute(
    `DELETE FROM mpesa_callback_events
     WHERE checkout_request_id IN (
       SELECT checkout_request_id FROM mpesa_payment_requests
       WHERE JSON_CONTAINS(reservations, JSON_OBJECT('productId', ?))
     )`,
    [id],
  );
  await connection.execute(
    "DELETE FROM mpesa_payment_requests WHERE JSON_CONTAINS(reservations, JSON_OBJECT('productId', ?))",
    [id],
  );
  await connection.execute(
    "DELETE FROM held_sales WHERE JSON_CONTAINS(cart, JSON_OBJECT('productId', ?))",
    [id],
  );
  await connection.execute(
    "DELETE FROM offline_sale_sync WHERE JSON_CONTAINS(payload, JSON_OBJECT('productId', ?), '$.items')",
    [id],
  );
  await connection.execute(
    `DELETE FROM sale_item_batches
     WHERE sale_item_id IN (SELECT id FROM sale_items WHERE product_id = ?)
        OR inventory_batch_id IN (SELECT id FROM inventory_batches WHERE product_id = ?)`,
    [id, id],
  );
  await connection.execute(
    `DELETE FROM inventory_transfer_batches
     WHERE transfer_item_id IN (SELECT id FROM inventory_transfer_items WHERE product_id = ?)
        OR source_batch_id IN (SELECT id FROM inventory_batches WHERE product_id = ?)`,
    [id, id],
  );
  await connection.execute("DELETE FROM goods_received_items WHERE product_id = ?", [id]);
  await connection.execute("DELETE FROM purchase_order_items WHERE product_id = ?", [id]);
  await connection.execute("DELETE FROM stock_take_items WHERE product_id = ?", [id]);
  await connection.execute("DELETE FROM inventory_transfer_items WHERE product_id = ?", [id]);
  await connection.execute("DELETE FROM stock_movements WHERE product_id = ?", [id]);
  await connection.execute("DELETE FROM product_price_history WHERE product_id = ?", [id]);
  await connection.execute("DELETE FROM inventory_batches WHERE product_id = ?", [id]);
  await connection.execute("DELETE FROM inventory WHERE product_id = ?", [id]);
  return saleIds.length;
}

export async function deleteProduct(id: number, user: AuthUser) {
  return withTransaction(async (connection) => {
    const [products] = await connection.execute<Array<{
      id: number; sku: string; name: string; is_active: number; deleted_at: Date | null;
    } & import("mysql2").RowDataPacket>>(
      "SELECT id, sku, name, is_active, deleted_at FROM products WHERE id = ? FOR UPDATE",
      [id],
    );
    const product = products[0];
    if (!product || product.deleted_at) throw new HttpError(404, "Product not found.");

    const [inventory] = await connection.execute<Array<{
      on_hand: string; reserved: string;
    } & import("mysql2").RowDataPacket>>(
      "SELECT on_hand, reserved FROM inventory WHERE product_id = ? FOR UPDATE",
      [id],
    );
    if (!user.roles.includes("admin") && inventory.some((row) => Number(row.on_hand) > 0 || Number(row.reserved) > 0)) {
      throw new HttpError(409, "A product with on-hand or reserved stock can only be deleted by an administrator.");
    }
    if (inventory.some((row) => Number(row.reserved) > 0)) {
      throw new HttpError(409, "Resolve reserved stock before deleting this product.");
    }

    await assertNoOpenProductWork(connection, id);
    if (!user.roles.includes("admin") && await hasProductHistory(connection, id)) {
      throw new HttpError(409, "Products with transaction or stock history can only be deleted by an administrator.");
    }

    const [updated] = await connection.execute(
      `UPDATE products
       SET deleted_at = UTC_TIMESTAMP(3), deleted_by = ?, deleted_was_active = ?, is_active = FALSE
       WHERE id = ? AND deleted_at IS NULL`,
      [user.id, Boolean(product.is_active), id],
    );
    if ((updated as { affectedRows: number }).affectedRows !== 1) {
      throw new HttpError(409, "The product was changed by another user. Refresh and try again.");
    }
    await connection.execute(
      "INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details) VALUES (?, 'product.deleted', 'product', ?, ?)",
      [user.id, String(id), JSON.stringify({ sku: product.sku, name: product.name })],
    );
    return { id, deleted: true };
  });
}

export async function listRecycleBinProducts() {
  const [rows] = await pool.execute<Array<{
    id: number; sku: string; name: string; category_name: string | null; deleted_by_name: string | null;
    deleted_at: string; expires_at: string;
  } & import("mysql2").RowDataPacket>>(
    `SELECT p.id, p.sku, p.name, c.name AS category_name, u.name AS deleted_by_name,
            DATE_FORMAT(p.deleted_at, '%Y-%m-%dT%H:%i:%s.000Z') AS deleted_at,
            DATE_FORMAT(DATE_ADD(p.deleted_at, INTERVAL 30 DAY), '%Y-%m-%dT%H:%i:%s.000Z') AS expires_at
     FROM products p
     LEFT JOIN categories c ON c.id = p.category_id
     LEFT JOIN users u ON u.id = p.deleted_by
     WHERE p.deleted_at > UTC_TIMESTAMP(3) - INTERVAL ${RECYCLE_RETENTION_DAYS} DAY
     ORDER BY p.deleted_at DESC LIMIT 500`,
  );
  return rows.map((row) => ({
    id: row.id,
    sku: row.sku,
    name: row.name,
    category: row.category_name,
    deletedBy: row.deleted_by_name,
    deletedAt: row.deleted_at,
    expiresAt: row.expires_at,
  }));
}

export async function restoreDeletedProduct(id: number, user: AuthUser) {
  return withTransaction(async (connection) => {
    const [products] = await connection.execute<Array<{
      id: number; sku: string; name: string; can_restore: number;
    } & import("mysql2").RowDataPacket>>(
      `SELECT id, sku, name,
              (deleted_at > UTC_TIMESTAMP(3) - INTERVAL ${RECYCLE_RETENTION_DAYS} DAY) AS can_restore
       FROM products WHERE id = ? AND deleted_at IS NOT NULL FOR UPDATE`,
      [id],
    );
    const product = products[0];
    if (!product) throw new HttpError(404, "Deleted product not found.");
    if (!product.can_restore) {
      throw new HttpError(410, "This product has expired from the recycle bin and can no longer be restored.");
    }

    await connection.execute(
      `UPDATE products
       SET deleted_at = NULL, deleted_by = NULL, is_active = COALESCE(deleted_was_active, FALSE),
           deleted_was_active = NULL
       WHERE id = ? AND deleted_at IS NOT NULL`,
      [id],
    );
    await connection.execute(
      "INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details) VALUES (?, 'product.restored', 'product', ?, ?)",
      [user.id, String(id), JSON.stringify({ sku: product.sku, name: product.name })],
    );
    return { id, restored: true };
  });
}

let expiredProductCleanupRunning = false;

export async function purgeExpiredRecycleBinProducts(): Promise<number> {
  if (expiredProductCleanupRunning) return 0;
  expiredProductCleanupRunning = true;
  try {
    const [expiredProducts] = await pool.execute<Array<{
      id: number;
    } & import("mysql2").RowDataPacket>>(
      `SELECT id FROM products
       WHERE deleted_at <= UTC_TIMESTAMP(3) - INTERVAL ${RECYCLE_RETENTION_DAYS} DAY
       ORDER BY deleted_at LIMIT 50`,
    );
    let purgedCount = 0;
    for (const candidate of expiredProducts) {
      const purged = await withTransaction(async (connection) => {
        const [products] = await connection.execute<Array<{
          id: number; sku: string; name: string;
        } & import("mysql2").RowDataPacket>>(
          `SELECT id, sku, name FROM products
           WHERE id = ? AND deleted_at <= UTC_TIMESTAMP(3) - INTERVAL ${RECYCLE_RETENTION_DAYS} DAY
           FOR UPDATE`,
          [candidate.id],
        );
        const product = products[0];
        if (!product) return false;

        const deletedSales = await purgeProductHistory(connection, product.id);
        await connection.execute("DELETE FROM products WHERE id = ?", [product.id]);
        await connection.execute(
          "INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details) VALUES (NULL, 'product.purged', 'product', ?, ?)",
          [String(product.id), JSON.stringify({ sku: product.sku, name: product.name, deletedSales })],
        );
        return true;
      });
      if (purged) purgedCount += 1;
    }
    return purgedCount;
  } finally {
    expiredProductCleanupRunning = false;
  }
}
