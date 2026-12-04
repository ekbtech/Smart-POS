import { createHash, randomUUID } from "node:crypto";
import { Decimal } from "decimal.js";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { query, withTransaction } from "./db.js";
import { HttpError } from "./errors.js";
import type { AuthUser } from "./auth.js";

Decimal.set({ precision: 24, rounding: Decimal.ROUND_HALF_UP });

const quantity = z.string().regex(/^\d{1,9}(\.\d{1,3})?$/)
  .refine((value) => new Decimal(value).greaterThan(0), "Quantity must be greater than zero.");
const amount = z.string().regex(/^\d{1,10}(\.\d{1,2})?$/)
  .refine((value) => new Decimal(value).greaterThan(0), "Amount must be greater than zero.");

export const adjustmentSchema = z.object({
  productId: z.number().int().positive(),
  direction: z.enum(["in", "out"]),
  quantity,
  reason: z.string().trim().min(3).max(500),
  reference: z.string().trim().max(100).optional(),
  batchCode: z.string().trim().max(80).optional(),
  expiryDate: z.iso.date().nullable().optional(),
}).strict();

export function calculateRefundAmount(
  lineTotal: string,
  soldQuantity: string,
  refundedQuantity: string,
  refundedAmount: string,
  requestedQuantity: string,
): Decimal {
  const remainingQuantity = new Decimal(soldQuantity).minus(refundedQuantity);
  const returnQuantity = new Decimal(requestedQuantity);
  if (!returnQuantity.greaterThan(0) || returnQuantity.greaterThan(remainingQuantity)) {
    throw new HttpError(409, "Return quantity exceeds the remaining quantity.");
  }
  const remainingAmount = new Decimal(lineTotal).minus(refundedAmount);
  return returnQuantity.equals(remainingQuantity)
    ? remainingAmount
    : new Decimal(lineTotal).times(returnQuantity).dividedBy(soldQuantity).toDecimalPlaces(2, Decimal.ROUND_DOWN);
}

export const supplierSchema = z.object({
  name: z.string().trim().min(2).max(180),
  contactName: z.string().trim().max(150).optional(),
  email: z.union([z.email().max(254), z.literal("")]).optional(),
  phone: z.string().trim().max(40).optional(),
  address: z.string().trim().max(500).optional(),
  taxPin: z.string().trim().max(30).optional(),
}).strict();
export const updateSupplierSchema = supplierSchema.partial().strict()
  .refine((value) => Object.keys(value).length > 0, "Provide at least one supplier field to update.");

export const purchaseOrderSchema = z.object({
  supplierId: z.number().int().positive(),
  notes: z.string().trim().max(1000).optional(),
  items: z.array(z.object({
    productId: z.number().int().positive(),
    quantity,
    unitCost: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/),
  }).strict()).min(1).max(100)
    .superRefine((items, context) => {
      if (new Set(items.map((item) => item.productId)).size !== items.length) {
        context.addIssue({ code: "custom", message: "A product may only appear once per order." });
      }
    }),
}).strict();

export const receiveSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(80),
  reference: z.string().trim().max(80).optional(),
  items: z.array(z.object({
    purchaseOrderItemId: z.number().int().positive(),
    quantity,
    batchCode: z.string().trim().max(80).optional(),
    expiryDate: z.iso.date().nullable().optional(),
  }).strict()).min(1).max(100)
    .superRefine((items, context) => {
      if (new Set(items.map((item) => item.purchaseOrderItemId)).size !== items.length) {
        context.addIssue({ code: "custom", message: "Each purchase order line may only be received once per receipt." });
      }
    }),
}).strict();
export const stockTakeSchema = z.object({
  title: z.string().trim().min(3).max(180),
}).strict();
export const stockTakeCompletionSchema = z.object({
  items: z.array(z.object({
    productId: z.number().int().positive(),
    countedQuantity: z.string().regex(/^\d{1,9}(\.\d{1,3})?$/),
  }).strict()).min(1).max(5000)
    .superRefine((items, context) => {
      if (new Set(items.map((item) => item.productId)).size !== items.length) {
        context.addIssue({ code: "custom", message: "Each product may only be counted once." });
      }
    }),
}).strict();
export const inventoryTransferSchema = z.object({
  destinationBranchId: z.number().int().positive(),
  notes: z.string().trim().max(500).optional(),
  items: z.array(z.object({ productId: z.number().int().positive(), quantity }).strict()).min(1).max(100)
    .superRefine((items, context) => {
      if (new Set(items.map((item) => item.productId)).size !== items.length) {
        context.addIssue({ code: "custom", message: "A product may only appear once per transfer." });
      }
    }),
}).strict();
export const inventoryTransferReceiptSchema = z.object({
  items: z.array(z.object({
    productId: z.number().int().positive(),
    receivedQuantity: z.string().regex(/^\d{1,9}(\.\d{1,3})?$/),
  }).strict()).min(1).max(100)
    .superRefine((items, context) => {
      if (new Set(items.map((item) => item.productId)).size !== items.length) {
        context.addIssue({ code: "custom", message: "Each transfer product may only be received once." });
      }
    }),
}).strict();

export const customerSchema = z.object({
  name: z.string().trim().min(2).max(180),
  phone: z.string().trim().max(40).optional(),
  email: z.union([z.email().max(254), z.literal("")]).optional(),
  address: z.string().trim().max(500).optional(),
}).strict();
export const updateCustomerSchema = customerSchema.partial().strict()
  .refine((value) => Object.keys(value).length > 0, "Provide at least one customer field to update.");

export const openShiftSchema = z.object({
  openingCash: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/),
  counterNumber: z.string().trim().max(40).optional(),
  openingNotes: z.string().trim().max(1000).optional(),
  openedAt: z.iso.datetime().optional(),
}).strict();
export const closeShiftSchema = z.object({
  actualCash: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/),
  closingNotes: z.string().trim().max(1000).optional(),
}).strict();
export const shiftInvestigationSchema = z.object({
  investigationNotes: z.string().trim().min(3).max(2000),
}).strict();
export const cashMovementSchema = z.object({
  type: z.enum(["deposit", "withdrawal"]),
  amount,
  description: z.string().trim().min(3).max(500),
  reference: z.string().trim().max(100).optional(),
}).strict();
export const cashMovementsBatchSchema = z.object({
  items: z.array(cashMovementSchema).min(1).max(100),
}).strict();

export function calculateShiftExpectedCash(input: {
  openingCash: string; cashSales: string; cashIn: string; cashOut: string;
  cashRefunds: string; cashExpenses: string;
}): string {
  return new Decimal(input.openingCash)
    .plus(input.cashSales)
    .plus(input.cashIn)
    .minus(input.cashOut)
    .minus(input.cashRefunds)
    .minus(input.cashExpenses)
    .toDecimalPlaces(2)
    .toFixed(2);
}

export const expenseSchema = z.object({
  category: z.string().trim().min(2).max(100),
  amount,
  description: z.string().trim().min(3).max(500),
  paymentMethod: z.enum(["cash", "mpesa", "card", "bank_transfer"]),
}).strict();

export const expenseDecisionSchema = z.object({ decision: z.enum(["approved", "rejected"]) }).strict();
export const refundSchema = z.object({
  reason: z.string().trim().min(3).max(500),
  items: z.array(z.object({
    saleItemId: z.number().int().positive(),
    quantity,
  }).strict()).min(1).max(100)
    .superRefine((items, context) => {
      if (new Set(items.map((item) => item.saleItemId)).size !== items.length) {
        context.addIssue({ code: "custom", message: "Each sale item can only appear once in a return." });
      }
    }),
}).strict();
export const cancelSaleSchema = z.object({
  reason: z.string().trim().min(3).max(500),
}).strict();

type OperationUser = AuthUser;
type InventoryRow = RowDataPacket & { product_id: number; on_hand: string; reserved: string };

function canAccessTransaction(user: OperationUser, branchId: number, cashierId: number): boolean {
  if (user.roles.includes("admin")) return true;
  return branchId === user.branchId
    && (user.modules?.includes("transaction_all") === true || cashierId === user.id);
}

async function writeAudit(
  connection: PoolConnection,
  userId: number,
  action: string,
  entity: string,
  id: string | number,
  details: Record<string, unknown>,
) {
  await connection.execute(
    "INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?)",
    [userId, action, entity, String(id), JSON.stringify(details)],
  );
}

export async function listInventory(branchId: number, search: string) {
  return query<Array<{
    id: number; sku: string; name: string; category: string | null; unit: string; on_hand: string;
    reserved: string; available: string; reorder_level: string; cost: string | null; updated_at: Date; has_image: number;
  } & RowDataPacket>>(
    `SELECT p.id, p.sku, p.name, c.name AS category, p.unit, COALESCE(i.on_hand, 0) AS on_hand,
            COALESCE(i.reserved, 0) AS reserved,
            GREATEST(COALESCE(i.on_hand - i.reserved, 0) - COALESCE(expired.quantity, 0), 0) AS available,
            p.reorder_level, p.purchase_price AS cost, COALESCE(i.updated_at, p.created_at) AS updated_at,
            (p.image_mime_type IS NOT NULL) AS has_image
     FROM products p
     LEFT JOIN categories c ON c.id = p.category_id
     LEFT JOIN inventory i ON i.product_id = p.id AND i.branch_id = ?
     LEFT JOIN (
       SELECT product_id, SUM(quantity_remaining) AS quantity
       FROM inventory_batches
       WHERE branch_id = ? AND expiry_date < CURDATE() AND quantity_remaining > 0
       GROUP BY product_id
     ) expired ON expired.product_id = p.id
     WHERE p.is_active = TRUE AND (? = '' OR p.name LIKE CONCAT('%', ?, '%') OR p.sku = ? OR p.barcode = ?)
     ORDER BY p.name LIMIT 250`,
    [branchId, branchId, search, search, search, search],
  );
}

export async function getInventorySummary(branchId: number) {
  const [summary] = await query<Array<{
    total_products: number;
    total_stock: string;
    low_stock_products: number;
    out_of_stock_products: number;
    stock_valuation: string;
    uncosted_products: number;
  } & RowDataPacket>>(
    `SELECT COUNT(*) AS total_products,
            COALESCE(SUM(available), 0) AS total_stock,
            COALESCE(SUM(CASE WHEN available > 0 AND available <= reorder_level THEN 1 ELSE 0 END), 0) AS low_stock_products,
            COALESCE(SUM(CASE WHEN available <= 0 THEN 1 ELSE 0 END), 0) AS out_of_stock_products,
            COALESCE(SUM(available * COALESCE(purchase_price, 0)), 0) AS stock_valuation,
            COALESCE(SUM(CASE WHEN available > 0 AND purchase_price IS NULL THEN 1 ELSE 0 END), 0) AS uncosted_products
     FROM (
       SELECT p.id, p.reorder_level, p.purchase_price,
              GREATEST(COALESCE(i.on_hand - i.reserved, 0) - COALESCE(expired.quantity, 0), 0) AS available
       FROM products p
       LEFT JOIN inventory i ON i.product_id = p.id AND i.branch_id = ?
       LEFT JOIN (
         SELECT product_id, SUM(quantity_remaining) AS quantity
         FROM inventory_batches
         WHERE branch_id = ? AND expiry_date < CURDATE() AND quantity_remaining > 0
         GROUP BY product_id
       ) expired ON expired.product_id = p.id
       WHERE p.is_active = TRUE
     ) stock_summary`,
    [branchId, branchId],
  );
  return {
    totalProducts: Number(summary?.total_products ?? 0),
    totalStock: summary?.total_stock ?? "0",
    lowStockProducts: Number(summary?.low_stock_products ?? 0),
    outOfStockProducts: Number(summary?.out_of_stock_products ?? 0),
    stockValuation: summary?.stock_valuation ?? "0",
    uncostedProducts: Number(summary?.uncosted_products ?? 0),
  };
}

export async function adjustInventory(input: z.infer<typeof adjustmentSchema>, user: OperationUser) {
  return withTransaction(async (connection) => {
    const [products] = await connection.execute<Array<RowDataPacket & { id: number; name: string }>>(
      "SELECT id, name FROM products WHERE id = ? AND is_active = TRUE AND deleted_at IS NULL FOR UPDATE",
      [input.productId],
    );
    if (!products[0]) throw new HttpError(404, "Product not found.");
    await connection.execute(
      "INSERT INTO inventory (branch_id, product_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE product_id = VALUES(product_id)",
      [user.branchId, input.productId],
    );
    const [inventory] = await connection.execute<InventoryRow[]>(
      "SELECT product_id, on_hand, reserved FROM inventory WHERE branch_id = ? AND product_id = ? FOR UPDATE",
      [user.branchId, input.productId],
    );
    const row = inventory[0];
    if (!row) throw new Error("Inventory row could not be locked.");
    const delta = new Decimal(input.quantity).times(input.direction === "in" ? 1 : -1);
    const next = new Decimal(row.on_hand).plus(delta);
    if (next.lessThan(row.reserved)) {
      throw new HttpError(409, `Cannot remove that quantity. ${row.reserved} units are reserved.`);
    }
    if (delta.isNegative()) {
      await consumeInventoryBatches(connection, user.branchId, input.productId, delta.abs(), true);
    } else {
      await addInventoryBatch(connection, user.branchId, input.productId, delta, {
        batchCode: input.batchCode || input.reference || null,
        expiryDate: input.expiryDate ?? null,
      });
    }
    await connection.execute(
      "UPDATE inventory SET on_hand = ? WHERE branch_id = ? AND product_id = ?",
      [next.toFixed(3), user.branchId, input.productId],
    );
    const reference = input.reference || `ADJ-${randomUUID().slice(0, 8).toUpperCase()}`;
    await connection.execute(
      `INSERT INTO stock_movements (branch_id, product_id, movement_type, quantity, reference, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [user.branchId, input.productId, "adjustment", delta.toFixed(3), `${reference}: ${input.reason}`, user.id],
    );
    await writeAudit(connection, user.id, "inventory.adjusted", "product", input.productId, {
      product: products[0].name, delta: delta.toFixed(3), reason: input.reason,
    });
    return { productId: input.productId, onHand: next.toFixed(3), delta: delta.toFixed(3), reference };
  });
}

export async function getStockMovements(branchId: number) {
  return query<Array<{
    id: number; product_name: string; sku: string; movement_type: string; quantity: string;
    reference: string | null; created_at: Date; user_name: string;
  } & RowDataPacket>>(
    `SELECT sm.id, p.name AS product_name, p.sku, sm.movement_type, sm.quantity,
            sm.reference, sm.created_at, u.name AS user_name
     FROM stock_movements sm JOIN products p ON p.id = sm.product_id JOIN users u ON u.id = sm.created_by
     WHERE sm.branch_id = ? ORDER BY sm.created_at DESC LIMIT 50`,
    [branchId],
  );
}

type BatchOptions = { batchCode?: string | null; expiryDate?: string | null; unitCost?: string | null };
type BatchRow = RowDataPacket & {
  id: number; quantity_remaining: string; expiry_date: string | null;
  batch_code?: string | null; unit_cost?: string | null;
};

async function addInventoryBatch(
  connection: PoolConnection,
  branchId: number,
  productId: number,
  quantityToAdd: Decimal,
  options: BatchOptions = {},
) {
  if (!quantityToAdd.greaterThan(0)) return;
  await connection.execute(
    `INSERT INTO inventory_batches
       (branch_id, product_id, batch_code, expiry_date, quantity_received, quantity_remaining, unit_cost)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      branchId, productId, options.batchCode ?? null, options.expiryDate ?? null,
      quantityToAdd.toFixed(3), quantityToAdd.toFixed(3), options.unitCost ?? null,
    ],
  );
}

async function consumeInventoryBatches(
  connection: PoolConnection,
  branchId: number,
  productId: number,
  quantityToRemove: Decimal,
  includeExpired: boolean,
) {
  const [batches] = await connection.execute<BatchRow[]>(
    `SELECT id, quantity_remaining, batch_code, DATE_FORMAT(expiry_date, '%Y-%m-%d') AS expiry_date, unit_cost
     FROM inventory_batches
     WHERE branch_id = ? AND product_id = ? AND quantity_remaining > 0
     ORDER BY expiry_date IS NULL, expiry_date, id
     FOR UPDATE`,
    [branchId, productId],
  );
  const usable = batches.filter((batch) => includeExpired
    || !batch.expiry_date
    || batch.expiry_date >= new Date().toISOString().slice(0, 10));
  const available = usable.reduce((sum, batch) => sum.plus(batch.quantity_remaining), new Decimal(0));
  if (available.lessThan(quantityToRemove)) {
    throw new HttpError(409, `Only ${available.toFixed(3)} unexpired batch units are available.`);
  }
  let remaining = quantityToRemove;
  const consumed: Array<{
    batchId: number; quantity: Decimal; batchCode: string | null;
    expiryDate: string | null; unitCost: string | null;
  }> = [];
  for (const batch of usable) {
    if (remaining.isZero()) break;
    const take = Decimal.min(remaining, new Decimal(batch.quantity_remaining));
    if (take.isZero()) continue;
    await connection.execute(
      "UPDATE inventory_batches SET quantity_remaining = quantity_remaining - ? WHERE id = ?",
      [take.toFixed(3), batch.id],
    );
    consumed.push({
      batchId: batch.id, quantity: take, batchCode: batch.batch_code ?? null,
      expiryDate: batch.expiry_date, unitCost: batch.unit_cost ?? null,
    });
    remaining = remaining.minus(take);
  }
  return consumed;
}

async function restoreSaleBatches(
  connection: PoolConnection,
  branchId: number,
  productId: number,
  saleItemId: number,
  quantityToRestore: Decimal,
) {
  const [allocations] = await connection.execute<Array<RowDataPacket & {
    inventory_batch_id: number; quantity: string;
  }>>(
    `SELECT sib.inventory_batch_id, SUM(sib.quantity) AS quantity
     FROM sale_item_batches sib JOIN inventory_batches b ON b.id = sib.inventory_batch_id
     WHERE sib.sale_item_id = ? AND b.branch_id = ? AND b.product_id = ?
     GROUP BY sib.inventory_batch_id ORDER BY sib.inventory_batch_id`,
    [saleItemId, branchId, productId],
  );
  let remaining = quantityToRestore;
  for (const allocation of allocations) {
    if (remaining.isZero()) break;
    const restore = Decimal.min(remaining, new Decimal(allocation.quantity));
    if (restore.isZero()) continue;
    await connection.execute(
      "UPDATE inventory_batches SET quantity_remaining = quantity_remaining + ? WHERE id = ?",
      [restore.toFixed(3), allocation.inventory_batch_id],
    );
    remaining = remaining.minus(restore);
  }
  if (remaining.greaterThan(0)) {
    await addInventoryBatch(connection, branchId, productId, remaining, { batchCode: "RETURN-UNTRACKED" });
  }
}

export async function listExpiryBatches(branchId: number, days: number) {
  return query<Array<{
    id: number; product_id: number; name: string; sku: string; batch_code: string | null;
    expiry_date: string | null; quantity_remaining: string; unit: string;
  } & RowDataPacket>>(
    `SELECT b.id, b.product_id, p.name, p.sku, b.batch_code,
            DATE_FORMAT(b.expiry_date, '%Y-%m-%d') AS expiry_date,
            b.quantity_remaining, p.unit
     FROM inventory_batches b JOIN products p ON p.id = b.product_id
     WHERE b.branch_id = ? AND b.quantity_remaining > 0
       AND p.deleted_at IS NULL
       AND b.expiry_date IS NOT NULL
       AND b.expiry_date < DATE_ADD(CURDATE(), INTERVAL ? DAY)
     ORDER BY b.expiry_date, p.name LIMIT 500`,
    [branchId, days],
  );
}

export async function listStockTakes(branchId: number) {
  return query<Array<{
    id: number; reference: string; title: string; status: string; created_at: Date; completed_at: Date | null;
    created_by: string; counted_items: number; total_items: number;
  } & RowDataPacket>>(
    `SELECT st.id, st.reference, st.title, st.status, st.created_at, st.completed_at, u.name AS created_by,
            SUM(sti.counted_quantity IS NOT NULL) AS counted_items, COUNT(sti.id) AS total_items
     FROM stock_takes st JOIN users u ON u.id = st.created_by
     LEFT JOIN stock_take_items sti ON sti.stock_take_id = st.id
     WHERE st.branch_id = ? GROUP BY st.id ORDER BY st.created_at DESC LIMIT 50`,
    [branchId],
  );
}

export async function getStockTake(id: number, branchId: number) {
  const [takes, items] = await Promise.all([
    query<Array<{ id: number; reference: string; title: string; status: string; created_at: Date } & RowDataPacket>>(
      "SELECT id, reference, title, status, created_at FROM stock_takes WHERE id = ? AND branch_id = ? LIMIT 1",
      [id, branchId],
    ),
    query<Array<{
      product_id: number; sku: string; name: string; unit: string;
      expected_quantity: string; counted_quantity: string | null; variance: string | null;
    } & RowDataPacket>>(
      `SELECT sti.product_id, p.sku, p.name, p.unit, sti.expected_quantity, sti.counted_quantity, sti.variance
       FROM stock_take_items sti JOIN products p ON p.id = sti.product_id
       JOIN stock_takes st ON st.id = sti.stock_take_id
       WHERE st.id = ? AND st.branch_id = ? ORDER BY p.name`,
      [id, branchId],
    ),
  ]);
  if (!takes[0]) throw new HttpError(404, "Stock take not found.");
  return {
    ...takes[0],
    created_at: takes[0].created_at,
    items,
  };
}

export async function createStockTake(input: z.infer<typeof stockTakeSchema>, user: OperationUser) {
  return withTransaction(async (connection) => {
    const [activeProducts] = await connection.execute<Array<RowDataPacket & { id: number }>>(
      "SELECT id FROM products WHERE is_active = TRUE AND deleted_at IS NULL FOR UPDATE",
    );
    if (activeProducts.length > 5000) {
      throw new HttpError(422, "A stock take cannot include more than 5,000 active products.");
    }
    const reference = `ST-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const [result] = await connection.execute(
      "INSERT INTO stock_takes (branch_id, reference, title, created_by) VALUES (?, ?, ?, ?)",
      [user.branchId, reference, input.title, user.id],
    );
    const id = (result as { insertId: number }).insertId;
    await connection.execute(
      `INSERT INTO stock_take_items (stock_take_id, product_id, expected_quantity)
       SELECT ?, p.id, COALESCE(i.on_hand, 0)
       FROM products p LEFT JOIN inventory i ON i.product_id = p.id AND i.branch_id = ?
       WHERE p.is_active = TRUE AND p.deleted_at IS NULL`,
      [id, user.branchId],
    );
    await writeAudit(connection, user.id, "stock_take.created", "stock_take", id, { reference, title: input.title });
    return { id, reference, title: input.title, status: "draft" };
  });
}

export async function completeStockTake(
  id: number,
  input: z.infer<typeof stockTakeCompletionSchema>,
  user: OperationUser,
) {
  return withTransaction(async (connection) => {
    const [takes] = await connection.execute<Array<RowDataPacket & { id: number; branch_id: number; reference: string; status: string }>>(
      "SELECT id, branch_id, reference, status FROM stock_takes WHERE id = ? FOR UPDATE",
      [id],
    );
    const take = takes[0];
    if (!take || take.branch_id !== user.branchId) throw new HttpError(404, "Stock take not found.");
    if (take.status !== "draft") throw new HttpError(409, "This stock take has already been completed.");
    const [items] = await connection.execute<Array<RowDataPacket & { product_id: number; expected_quantity: string }>>(
      "SELECT product_id, expected_quantity FROM stock_take_items WHERE stock_take_id = ? ORDER BY product_id FOR UPDATE",
      [id],
    );
    if (items.length !== input.items.length
      || items.some((item) => !input.items.some((count) => count.productId === item.product_id))) {
      throw new HttpError(400, "Provide one physical count for every product in the stock take.");
    }
    const countByProduct = new Map(input.items.map((item) => [item.productId, new Decimal(item.countedQuantity)]));
    let changed = 0;
    for (const item of items) {
      const counted = countByProduct.get(item.product_id)!;
      await connection.execute(
        "INSERT INTO inventory (branch_id, product_id, on_hand, reserved) VALUES (?, ?, 0, 0) ON DUPLICATE KEY UPDATE product_id = VALUES(product_id)",
        [user.branchId, item.product_id],
      );
      const [balances] = await connection.execute<InventoryRow[]>(
        "SELECT product_id, on_hand, reserved FROM inventory WHERE branch_id = ? AND product_id = ? FOR UPDATE",
        [user.branchId, item.product_id],
      );
      const balance = balances[0];
      if (!balance) throw new Error("Stock take inventory row could not be locked.");
      if (counted.lessThan(balance.reserved)) {
        throw new HttpError(409, `The count for product ${item.product_id} is below its reserved quantity.`);
      }
      const systemQuantity = new Decimal(balance.on_hand);
      const variance = counted.minus(systemQuantity);
      if (!variance.isZero()) {
        if (variance.isPositive()) {
          await addInventoryBatch(connection, user.branchId, item.product_id, variance, { batchCode: take.reference });
        } else {
          await consumeInventoryBatches(connection, user.branchId, item.product_id, variance.abs(), true);
        }
        await connection.execute(
          "UPDATE inventory SET on_hand = ? WHERE branch_id = ? AND product_id = ?",
          [counted.toFixed(3), user.branchId, item.product_id],
        );
        await connection.execute(
          `INSERT INTO stock_movements (branch_id, product_id, movement_type, quantity, reference, created_by)
           VALUES (?, ?, 'stock_take', ?, ?, ?)`,
          [user.branchId, item.product_id, variance.toFixed(3), take.reference, user.id],
        );
        changed += 1;
      }
      await connection.execute(
        "UPDATE stock_take_items SET expected_quantity = ?, counted_quantity = ?, variance = ? WHERE stock_take_id = ? AND product_id = ?",
        [systemQuantity.toFixed(3), counted.toFixed(3), variance.toFixed(3), id, item.product_id],
      );
    }
    await connection.execute(
      "UPDATE stock_takes SET status = 'completed', completed_by = ?, completed_at = CURRENT_TIMESTAMP WHERE id = ?",
      [user.id, id],
    );
    await writeAudit(connection, user.id, "stock_take.completed", "stock_take", id, {
      reference: take.reference, productsCounted: items.length, changed,
    });
    return { id, status: "completed", productsCounted: items.length, changed };
  });
}

export async function listTransferBranches(branchId: number) {
  return query<Array<{ id: number; name: string; code: string } & RowDataPacket>>(
    "SELECT id, name, code FROM branches WHERE id <> ? ORDER BY name",
    [branchId],
  );
}

export async function listInventoryTransfers(branchId: number) {
  return query<Array<{
    id: number; reference: string; source_branch_id: number; source_branch: string;
    destination_branch_id: number; destination_branch: string; status: string; notes: string | null;
    created_at: Date; dispatched_at: Date | null; received_at: Date | null;
    total_items: number; quantity_dispatched: string | null; quantity_received: string | null;
  } & RowDataPacket>>(
    `SELECT t.id, t.reference, t.source_branch_id, source.name AS source_branch,
            t.destination_branch_id, destination.name AS destination_branch, t.status, t.notes,
            t.created_at, t.dispatched_at, t.received_at, COUNT(i.id) AS total_items,
            SUM(i.quantity_dispatched) AS quantity_dispatched, SUM(i.quantity_received) AS quantity_received
     FROM inventory_transfers t
     JOIN branches source ON source.id = t.source_branch_id
     JOIN branches destination ON destination.id = t.destination_branch_id
     LEFT JOIN inventory_transfer_items i ON i.transfer_id = t.id
     WHERE t.source_branch_id = ? OR t.destination_branch_id = ?
     GROUP BY t.id ORDER BY t.created_at DESC LIMIT 100`,
    [branchId, branchId],
  );
}

export async function getInventoryTransfer(id: number, branchId: number) {
  const [transfers, items] = await Promise.all([
    query<Array<{
      id: number; reference: string; source_branch_id: number; source_branch: string;
      destination_branch_id: number; destination_branch: string; status: string; notes: string | null;
      created_at: Date; dispatched_at: Date | null; received_at: Date | null;
    } & RowDataPacket>>(
      `SELECT t.id, t.reference, t.source_branch_id, source.name AS source_branch,
              t.destination_branch_id, destination.name AS destination_branch, t.status, t.notes,
              t.created_at, t.dispatched_at, t.received_at
       FROM inventory_transfers t
       JOIN branches source ON source.id = t.source_branch_id
       JOIN branches destination ON destination.id = t.destination_branch_id
       WHERE t.id = ? AND (t.source_branch_id = ? OR t.destination_branch_id = ?) LIMIT 1`,
      [id, branchId, branchId],
    ),
    query<Array<{
      product_id: number; sku: string; name: string; unit: string;
      quantity_requested: string; quantity_dispatched: string | null;
      quantity_received: string | null; quantity_variance: string | null;
    } & RowDataPacket>>(
      `SELECT i.product_id, p.sku, p.name, p.unit, i.quantity_requested, i.quantity_dispatched,
              i.quantity_received, i.quantity_variance
       FROM inventory_transfer_items i
       JOIN inventory_transfers t ON t.id = i.transfer_id
       JOIN products p ON p.id = i.product_id
       WHERE t.id = ? AND (t.source_branch_id = ? OR t.destination_branch_id = ?)
       ORDER BY p.name`,
      [id, branchId, branchId],
    ),
  ]);
  if (!transfers[0]) throw new HttpError(404, "Inventory transfer not found.");
  return { ...transfers[0], items };
}

export async function createInventoryTransfer(input: z.infer<typeof inventoryTransferSchema>, user: AuthUser) {
  return withTransaction(async (connection) => {
    if (input.destinationBranchId === user.branchId) {
      throw new HttpError(400, "The destination must be a different branch.");
    }
    const [branches] = await connection.execute<Array<RowDataPacket & { id: number }>>(
      "SELECT id FROM branches WHERE id = ?",
      [input.destinationBranchId],
    );
    if (!branches[0]) throw new HttpError(404, "Destination branch not found.");
    const productIds = input.items.map((item) => item.productId);
    const placeholders = productIds.map(() => "?").join(", ");
    const [products] = await connection.execute<Array<RowDataPacket & { id: number }>>(
      `SELECT id FROM products WHERE is_active = TRUE AND deleted_at IS NULL AND id IN (${placeholders}) FOR UPDATE`,
      productIds,
    );
    if (products.length !== productIds.length) throw new HttpError(404, "One or more products are unavailable.");

    const reference = `TR-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const [result] = await connection.execute(
      `INSERT INTO inventory_transfers
         (reference, source_branch_id, destination_branch_id, notes, created_by)
       VALUES (?, ?, ?, ?, ?)`,
      [reference, user.branchId, input.destinationBranchId, input.notes || null, user.id],
    );
    const id = (result as { insertId: number }).insertId;
    for (const item of input.items) {
      await connection.execute(
        "INSERT INTO inventory_transfer_items (transfer_id, product_id, quantity_requested) VALUES (?, ?, ?)",
        [id, item.productId, item.quantity],
      );
    }
    await writeAudit(connection, user.id, "inventory_transfer.created", "inventory_transfer", id, {
      reference, sourceBranchId: user.branchId, destinationBranchId: input.destinationBranchId,
      products: input.items.length,
    });
    return { id, reference, status: "draft" };
  });
}

export async function dispatchInventoryTransfer(id: number, user: AuthUser) {
  return withTransaction(async (connection) => {
    const [transfers] = await connection.execute<Array<RowDataPacket & {
      id: number; reference: string; source_branch_id: number; status: string;
    }>>(
      "SELECT id, reference, source_branch_id, status FROM inventory_transfers WHERE id = ? FOR UPDATE",
      [id],
    );
    const transfer = transfers[0];
    if (!transfer || transfer.source_branch_id !== user.branchId) throw new HttpError(404, "Inventory transfer not found.");
    if (transfer.status !== "draft") throw new HttpError(409, "Only draft transfers can be dispatched.");
    const [items] = await connection.execute<Array<RowDataPacket & {
      id: number; product_id: number; quantity_requested: string; name: string;
    }>>(
      `SELECT i.id, i.product_id, i.quantity_requested, p.name
       FROM inventory_transfer_items i JOIN products p ON p.id = i.product_id
       WHERE i.transfer_id = ? ORDER BY i.product_id FOR UPDATE`,
      [id],
    );
    for (const item of items) {
      await connection.execute(
        "INSERT INTO inventory (branch_id, product_id, on_hand, reserved) VALUES (?, ?, 0, 0) ON DUPLICATE KEY UPDATE product_id = VALUES(product_id)",
        [user.branchId, item.product_id],
      );
      const [balances] = await connection.execute<InventoryRow[]>(
        "SELECT product_id, on_hand, reserved FROM inventory WHERE branch_id = ? AND product_id = ? FOR UPDATE",
        [user.branchId, item.product_id],
      );
      const balance = balances[0];
      if (!balance) throw new Error("Source inventory row could not be locked.");
      const quantityToSend = new Decimal(item.quantity_requested);
      const available = new Decimal(balance.on_hand).minus(balance.reserved);
      if (available.lessThan(quantityToSend)) {
        throw new HttpError(409, `Only ${available.toFixed(3)} units are available for ${item.name}.`);
      }
      const allocations = await consumeInventoryBatches(connection, user.branchId, item.product_id, quantityToSend, true);
      for (const allocation of allocations) {
        await connection.execute(
          `INSERT INTO inventory_transfer_batches
             (transfer_item_id, source_batch_id, batch_code, expiry_date, unit_cost, quantity_dispatched)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            item.id, allocation.batchId, allocation.batchCode, allocation.expiryDate,
            allocation.unitCost, allocation.quantity.toFixed(3),
          ],
        );
      }
      await connection.execute(
        "UPDATE inventory SET on_hand = on_hand - ? WHERE branch_id = ? AND product_id = ?",
        [quantityToSend.toFixed(3), user.branchId, item.product_id],
      );
      await connection.execute(
        "UPDATE inventory_transfer_items SET quantity_dispatched = ? WHERE id = ?",
        [quantityToSend.toFixed(3), item.id],
      );
      await connection.execute(
        `INSERT INTO stock_movements (branch_id, product_id, movement_type, quantity, reference, created_by)
         VALUES (?, ?, 'transfer', ?, ?, ?)`,
        [user.branchId, item.product_id, quantityToSend.negated().toFixed(3), `${transfer.reference} dispatch`, user.id],
      );
    }
    await connection.execute(
      "UPDATE inventory_transfers SET status = 'in_transit', dispatched_by = ?, dispatched_at = CURRENT_TIMESTAMP WHERE id = ?",
      [user.id, id],
    );
    await writeAudit(connection, user.id, "inventory_transfer.dispatched", "inventory_transfer", id, {
      reference: transfer.reference, products: items.length,
    });
    return { id, status: "in_transit" };
  });
}

export async function receiveInventoryTransfer(
  id: number,
  input: z.infer<typeof inventoryTransferReceiptSchema>,
  user: AuthUser,
) {
  return withTransaction(async (connection) => {
    const [transfers] = await connection.execute<Array<RowDataPacket & {
      id: number; reference: string; destination_branch_id: number; status: string;
    }>>(
      "SELECT id, reference, destination_branch_id, status FROM inventory_transfers WHERE id = ? FOR UPDATE",
      [id],
    );
    const transfer = transfers[0];
    if (!transfer || transfer.destination_branch_id !== user.branchId) throw new HttpError(404, "Inventory transfer not found.");
    if (transfer.status !== "in_transit") throw new HttpError(409, "Only in-transit transfers can be received.");
    const [items] = await connection.execute<Array<RowDataPacket & {
      id: number; product_id: number; quantity_dispatched: string | null; name: string;
    }>>(
      `SELECT i.id, i.product_id, i.quantity_dispatched, p.name
       FROM inventory_transfer_items i JOIN products p ON p.id = i.product_id
       WHERE i.transfer_id = ? ORDER BY i.product_id FOR UPDATE`,
      [id],
    );
    if (items.length !== input.items.length
      || items.some((item) => !input.items.some((received) => received.productId === item.product_id))) {
      throw new HttpError(400, "Provide one received quantity for every product in the transfer.");
    }
    const quantityByProduct = new Map(input.items.map((item) => [item.productId, new Decimal(item.receivedQuantity)]));
    const discrepancies: Array<{ productId: number; sent: string; received: string; variance: string }> = [];
    for (const item of items) {
      const sent = item.quantity_dispatched ? new Decimal(item.quantity_dispatched) : new Decimal(0);
      const received = quantityByProduct.get(item.product_id)!;
      if (received.greaterThan(sent)) {
        throw new HttpError(400, `Received quantity cannot exceed the dispatched quantity for ${item.name}.`);
      }
      const variance = received.minus(sent);
      if (!variance.isZero()) {
        discrepancies.push({
          productId: item.product_id, sent: sent.toFixed(3),
          received: received.toFixed(3), variance: variance.toFixed(3),
        });
      }
      const [allocations] = await connection.execute<Array<RowDataPacket & {
        batch_code: string | null; expiry_date: string | null; unit_cost: string | null; quantity_dispatched: string;
      }>>(
        `SELECT batch_code, DATE_FORMAT(expiry_date, '%Y-%m-%d') AS expiry_date, unit_cost, quantity_dispatched
         FROM inventory_transfer_batches WHERE transfer_item_id = ?
         ORDER BY expiry_date IS NULL, expiry_date, source_batch_id`,
        [item.id],
      );
      if (sent.greaterThan(0) && !allocations.length) {
        throw new Error("Dispatched transfer is missing its source batch allocations.");
      }
      let remaining = received;
      for (const allocation of allocations) {
        if (remaining.isZero()) break;
        const quantityToReceive = Decimal.min(remaining, new Decimal(allocation.quantity_dispatched));
        if (!quantityToReceive.greaterThan(0)) continue;
        await addInventoryBatch(connection, user.branchId, item.product_id, quantityToReceive, {
          batchCode: allocation.batch_code, expiryDate: allocation.expiry_date, unitCost: allocation.unit_cost,
        });
        remaining = remaining.minus(quantityToReceive);
      }
      if (remaining.greaterThan(0)) throw new Error("Received quantity exceeds the dispatched batch allocation.");
      if (received.greaterThan(0)) {
        await connection.execute(
          "INSERT INTO inventory (branch_id, product_id, on_hand, reserved) VALUES (?, ?, 0, 0) ON DUPLICATE KEY UPDATE product_id = VALUES(product_id)",
          [user.branchId, item.product_id],
        );
        await connection.execute(
          "UPDATE inventory SET on_hand = on_hand + ? WHERE branch_id = ? AND product_id = ?",
          [received.toFixed(3), user.branchId, item.product_id],
        );
        await connection.execute(
          `INSERT INTO stock_movements (branch_id, product_id, movement_type, quantity, reference, created_by)
           VALUES (?, ?, 'transfer', ?, ?, ?)`,
          [user.branchId, item.product_id, received.toFixed(3), `${transfer.reference} receipt`, user.id],
        );
      }
      await connection.execute(
        "UPDATE inventory_transfer_items SET quantity_received = ?, quantity_variance = ? WHERE id = ?",
        [received.toFixed(3), variance.toFixed(3), item.id],
      );
    }
    await connection.execute(
      "UPDATE inventory_transfers SET status = 'received', received_by = ?, received_at = CURRENT_TIMESTAMP WHERE id = ?",
      [user.id, id],
    );
    await writeAudit(connection, user.id, "inventory_transfer.received", "inventory_transfer", id, {
      reference: transfer.reference, products: items.length, discrepancies,
    });
    return { id, status: "received", discrepancies };
  });
}

export async function listSuppliers() {
  return query<Array<{ id: number; name: string; contact_name: string | null; email: string | null; phone: string | null; address: string | null; tax_pin: string | null } & RowDataPacket>>(
    "SELECT id, name, contact_name, email, phone, address, tax_pin FROM suppliers WHERE is_active = TRUE ORDER BY name LIMIT 250",
  );
}

export async function createSupplier(input: z.infer<typeof supplierSchema>, user: OperationUser) {
  return withTransaction(async (connection) => {
    const [result] = await connection.execute(
      "INSERT INTO suppliers (name, contact_name, email, phone, address, tax_pin) VALUES (?, ?, ?, ?, ?, ?)",
      [input.name, input.contactName || null, input.email || null, input.phone || null, input.address || null, input.taxPin || null],
    );
    const id = (result as { insertId: number }).insertId;
    await writeAudit(connection, user.id, "supplier.created", "supplier", id, { name: input.name });
    return { id, name: input.name };
  });
}

export async function updateSupplier(id: number, input: z.infer<typeof updateSupplierSchema>, user: OperationUser) {
  return withTransaction(async (connection) => {
    const [suppliers] = await connection.execute<Array<{ id: number } & RowDataPacket>>(
      "SELECT id FROM suppliers WHERE id = ? AND is_active = TRUE FOR UPDATE",
      [id],
    );
    if (!suppliers[0]) throw new HttpError(404, "Supplier not found.");

    const assignments: string[] = [];
    const values: Array<string | null> = [];
    const add = (column: string, value: string | undefined) => {
      if (value === undefined) return;
      assignments.push(`${column} = ?`);
      values.push(value || null);
    };
    add("name", input.name);
    add("contact_name", input.contactName);
    add("email", input.email);
    add("phone", input.phone);
    add("address", input.address);
    add("tax_pin", input.taxPin);
    await connection.execute(`UPDATE suppliers SET ${assignments.join(", ")} WHERE id = ?`, [...values, id]);
    await writeAudit(connection, user.id, "supplier.updated", "supplier", id, { fields: Object.keys(input) });
    return { id, updated: true };
  });
}

export async function deleteSupplier(id: number, user: OperationUser) {
  return withTransaction(async (connection) => {
    const [suppliers] = await connection.execute<Array<{ id: number; name: string } & RowDataPacket>>(
      "SELECT id, name FROM suppliers WHERE id = ? AND is_active = TRUE FOR UPDATE",
      [id],
    );
    if (!suppliers[0]) throw new HttpError(404, "Supplier not found.");
    const [orders] = await connection.execute<Array<{ total: number } & RowDataPacket>>(
      "SELECT COUNT(*) AS total FROM purchase_orders WHERE supplier_id = ?",
      [id],
    );
    const [requests] = await connection.execute<Array<{ total: number } & RowDataPacket>>(
      "SELECT COUNT(*) AS total FROM purchase_requests WHERE supplier_id = ?",
      [id],
    );
    const linkedRecords = [
      Number(orders[0]?.total ?? 0) > 0
        ? `${Number(orders[0].total)} purchase order${Number(orders[0].total) === 1 ? "" : "s"}`
        : "",
      Number(requests[0]?.total ?? 0) > 0
        ? `${Number(requests[0].total)} purchase request${Number(requests[0].total) === 1 ? "" : "s"}`
        : "",
    ].filter(Boolean);
    if (linkedRecords.length) {
      throw new HttpError(409, `Cannot delete this supplier because it is linked to ${linkedRecords.join(" and ")}. Existing purchase records were preserved.`);
    }
    await connection.execute("DELETE FROM suppliers WHERE id = ?", [id]);
    await writeAudit(connection, user.id, "supplier.deleted", "supplier", id, { name: suppliers[0].name });
    return { id, deleted: true };
  });
}

export async function listPurchaseOrders(branchId: number, user: AuthUser) {
  const requesterFilter = user.roles.includes("cashier") && !user.modules?.includes("stock_receiving")
    ? "AND po.purchase_request_id IN (SELECT id FROM purchase_requests WHERE requested_by = ?)"
    : "";
  const parameters = user.roles.includes("cashier") ? [branchId, user.id] : [branchId];
  return query<Array<{
    id: number; order_number: string; status: string; supplier_name: string | null; created_by_name: string;
    created_at: Date; item_count: number; ordered_quantity: string; received_quantity: string; total_amount: string;
  } & RowDataPacket>>(
    `SELECT po.id, po.order_number, po.status, s.name AS supplier_name, creator.name AS created_by_name, po.created_at,
            COUNT(poi.id) AS item_count, COALESCE(SUM(poi.quantity_ordered), 0) AS ordered_quantity,
            COALESCE(SUM(poi.quantity_received), 0) AS received_quantity,
            COALESCE(SUM(poi.quantity_ordered * poi.unit_cost), 0) AS total_amount
     FROM purchase_orders po LEFT JOIN suppliers s ON s.id = po.supplier_id
     JOIN users creator ON creator.id = po.created_by
     LEFT JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
     WHERE po.branch_id = ? ${requesterFilter}
     GROUP BY po.id ORDER BY po.created_at DESC LIMIT 100`,
    parameters,
  );
}

export async function getPurchaseOrder(id: number, branchId: number, user: AuthUser) {
  const requesterFilter = user.roles.includes("cashier") && !user.modules?.includes("stock_receiving")
    ? "AND po.purchase_request_id IN (SELECT id FROM purchase_requests WHERE requested_by = ?)"
    : "";
  const parameters = user.roles.includes("cashier") ? [id, branchId, user.id] : [id, branchId];
  const [orders, items, receiptRows] = await Promise.all([
    query<Array<{
      id: number; order_number: string; status: string; supplier_name: string | null; created_by_name: string;
      created_at: Date; notes: string | null;
    } & RowDataPacket>>(
      `SELECT po.id, po.order_number, po.status, s.name AS supplier_name, creator.name AS created_by_name,
              po.created_at, po.notes
       FROM purchase_orders po LEFT JOIN suppliers s ON s.id = po.supplier_id
       JOIN users creator ON creator.id = po.created_by
      WHERE po.id = ? AND po.branch_id = ? ${requesterFilter} LIMIT 1`,
      parameters,
    ),
    query<Array<{
      id: number; product_id: number; name: string; sku: string; quantity_ordered: string;
      quantity_received: string; unit_cost: string;
    } & RowDataPacket>>(
      `SELECT poi.id, poi.product_id, p.name, p.sku, poi.quantity_ordered, poi.quantity_received, poi.unit_cost
       FROM purchase_order_items poi JOIN purchase_orders po ON po.id = poi.purchase_order_id
       JOIN products p ON p.id = poi.product_id
       WHERE po.id = ? AND po.branch_id = ? ${requesterFilter} ORDER BY p.name`,
      parameters,
    ),
    query<Array<{
       id: number; reference: string | null; received_at: Date; received_by: string;
       product_name: string; quantity: string; unit_cost: string;
    } & RowDataPacket>>(
       `SELECT grn.id, grn.reference, grn.created_at AS received_at, receiver.name AS received_by,
               p.name AS product_name, gri.quantity, gri.unit_cost
        FROM goods_received_notes grn
        JOIN purchase_orders po ON po.id = grn.purchase_order_id
        JOIN users receiver ON receiver.id = grn.received_by
        JOIN goods_received_items gri ON gri.grn_id = grn.id
        JOIN products p ON p.id = gri.product_id
        WHERE po.id = ? AND po.branch_id = ? ${requesterFilter}
        ORDER BY grn.id, gri.id`,
       parameters,
    ),
  ]);
  if (!orders[0]) throw new HttpError(404, "Purchase order not found.");
  const receipts = new Map<number, {
    id: number; reference: string | null; receivedAt: string; receivedBy: string;
    items: Array<{ product: string; quantity: string; unitCost: string }>;
  }>();
  for (const row of receiptRows) {
    const receipt = receipts.get(row.id) ?? {
       id: row.id,
       reference: row.reference,
       receivedAt: row.received_at.toISOString(),
       receivedBy: row.received_by,
       items: [],
    };
    receipt.items.push({ product: row.product_name, quantity: row.quantity, unitCost: row.unit_cost });
    receipts.set(row.id, receipt);
  }
  return {
    order: { id: orders[0].id, orderNumber: orders[0].order_number, status: orders[0].status,
      supplier: orders[0].supplier_name, createdBy: orders[0].created_by_name,
      notes: orders[0].notes, createdAt: orders[0].created_at.toISOString(),
      totalAmount: items.reduce((sum, item) => sum.plus(new Decimal(item.quantity_ordered).times(item.unit_cost)), new Decimal(0))
        .toDecimalPlaces(2).toFixed(2) },
    items: items.map((item) => ({
      id: item.id, productId: item.product_id, name: item.name, sku: item.sku,
      quantityOrdered: item.quantity_ordered, quantityReceived: item.quantity_received, unitCost: item.unit_cost,
    })),
    receipts: [...receipts.values()],
  };
}

export async function createPurchaseOrder(input: z.infer<typeof purchaseOrderSchema>, user: OperationUser) {
  return withTransaction(async (connection) => {
    const [supplierRows] = await connection.execute<Array<RowDataPacket & { id: number }>>(
      "SELECT id FROM suppliers WHERE id = ? AND is_active = TRUE",
      [input.supplierId],
    );
    if (!supplierRows[0]) throw new HttpError(404, "Supplier not found.");
    const orderNumber = `PO-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const [result] = await connection.execute(
      "INSERT INTO purchase_orders (branch_id, supplier_id, order_number, notes, created_by) VALUES (?, ?, ?, ?, ?)",
      [user.branchId, input.supplierId, orderNumber, input.notes || null, user.id],
    );
    const id = (result as { insertId: number }).insertId;
    for (const item of input.items) {
      const [products] = await connection.execute<Array<RowDataPacket & { id: number }>>(
        "SELECT id FROM products WHERE id = ? AND is_active = TRUE AND deleted_at IS NULL FOR UPDATE",
        [item.productId],
      );
      if (!products[0]) throw new HttpError(404, `Product ${item.productId} not found.`);
      await connection.execute(
        "INSERT INTO purchase_order_items (purchase_order_id, product_id, quantity_ordered, unit_cost) VALUES (?, ?, ?, ?)",
        [id, item.productId, item.quantity, item.unitCost],
      );
    }
    await writeAudit(connection, user.id, "purchase_order.created", "purchase_order", id, { orderNumber, status: "draft" });
    return { id, orderNumber, status: "draft" };
  });
}

export async function approvePurchaseOrder(id: number, user: OperationUser) {
  return withTransaction(async (connection) => {
    const [orders] = await connection.execute<Array<RowDataPacket & { id: number; status: string; branch_id: number }>>(
      "SELECT id, status, branch_id FROM purchase_orders WHERE id = ? FOR UPDATE",
      [id],
    );
    const order = orders[0];
    if (!order || order.branch_id !== user.branchId) throw new HttpError(404, "Purchase order not found.");
    if (order.status !== "draft") throw new HttpError(409, "Only draft purchase orders can be approved.");
    await connection.execute("UPDATE purchase_orders SET status = 'ordered' WHERE id = ?", [id]);
    await writeAudit(connection, user.id, "purchase_order.approved", "purchase_order", id, {});
    return { id, status: "ordered" };
  });
}

export async function receivePurchaseOrder(
  orderId: number,
  input: z.infer<typeof receiveSchema>,
  user: OperationUser,
) {
  return withTransaction(async (connection) => {
    const [orderReferences] = await connection.execute<Array<RowDataPacket & { purchase_request_id: number | null }>>(
      "SELECT purchase_request_id FROM purchase_orders WHERE id = ? LIMIT 1",
      [orderId],
    );
    if (!orderReferences[0]) throw new HttpError(404, "Purchase order not found.");
    let linkedRequest: { id: number; request_number: string; requested_by: number } | null = null;
    if (orderReferences[0].purchase_request_id) {
      const [requests] = await connection.execute<Array<RowDataPacket & {
        id: number; request_number: string; requested_by: number;
      }>>(
        "SELECT id, request_number, requested_by FROM purchase_requests WHERE id = ? FOR UPDATE",
        [orderReferences[0].purchase_request_id],
      );
      if (!requests[0]) throw new Error("The purchase request linked to this order could not be found.");
      linkedRequest = requests[0];
    }
    const [orders] = await connection.execute<Array<RowDataPacket & {
      id: number; status: string; branch_id: number; order_number: string; purchase_request_id: number | null;
    }>>(
      "SELECT id, status, branch_id, order_number, purchase_request_id FROM purchase_orders WHERE id = ? FOR UPDATE",
      [orderId],
    );
    const order = orders[0];
    if (!order || order.branch_id !== user.branchId) throw new HttpError(404, "Purchase order not found.");
    const payloadHash = createHash("sha256").update(JSON.stringify({
      reference: input.reference || null,
      items: [...input.items]
        .map((item) => ({
          purchaseOrderItemId: item.purchaseOrderItemId,
          quantity: new Decimal(item.quantity).toFixed(3),
          batchCode: item.batchCode || null,
          expiryDate: item.expiryDate || null,
        }))
        .sort((left, right) => left.purchaseOrderItemId - right.purchaseOrderItemId),
    })).digest("hex");
    const [existingReceipts] = await connection.execute<Array<RowDataPacket & {
      id: number; reference: string | null; payload_hash: string | null;
    }>>(
      "SELECT id, reference, payload_hash FROM goods_received_notes WHERE purchase_order_id = ? AND idempotency_key = ? LIMIT 1",
      [orderId, input.idempotencyKey],
    );
    if (existingReceipts[0]) {
      if (existingReceipts[0].payload_hash !== payloadHash) {
        throw new HttpError(409, "This receiving submission key was already used with different details.");
      }
      return { id: existingReceipts[0].id, reference: existingReceipts[0].reference, orderStatus: order.status };
    }
    if (!["approved", "ordered", "partially_received"].includes(order.status)) {
      throw new HttpError(409, "Only approved purchase orders can receive goods.");
    }
    const grnNumber = input.reference || `GRN-${randomUUID().slice(0, 8).toUpperCase()}`;
    const [result] = await connection.execute(
      `INSERT INTO goods_received_notes
         (purchase_order_id, received_by, reference, idempotency_key, payload_hash)
       VALUES (?, ?, ?, ?, ?)`,
      [orderId, user.id, grnNumber, input.idempotencyKey, payloadHash],
    );
    const grnId = (result as { insertId: number }).insertId;
    let remainingItems = 0;
    for (const received of input.items) {
      const [itemRows] = await connection.execute<Array<RowDataPacket & {
        id: number; product_id: number; quantity_ordered: string; quantity_received: string; unit_cost: string;
      }>>(
        `SELECT id, product_id, quantity_ordered, quantity_received, unit_cost
         FROM purchase_order_items WHERE id = ? AND purchase_order_id = ? FOR UPDATE`,
        [received.purchaseOrderItemId, orderId],
      );
      const item = itemRows[0];
      if (!item) throw new HttpError(404, "Purchase order line not found.");
      const newReceived = new Decimal(item.quantity_received).plus(received.quantity);
      if (newReceived.greaterThan(item.quantity_ordered)) {
        throw new HttpError(409, `Received quantity exceeds the order quantity for product ${item.product_id}.`);
      }
      await connection.execute("UPDATE purchase_order_items SET quantity_received = ? WHERE id = ?", [newReceived.toFixed(3), item.id]);
      await connection.execute(
        "INSERT INTO goods_received_items (grn_id, product_id, quantity, unit_cost) VALUES (?, ?, ?, ?)",
        [grnId, item.product_id, received.quantity, item.unit_cost],
      );
      await addInventoryBatch(connection, user.branchId, item.product_id, new Decimal(received.quantity), {
        batchCode: received.batchCode || grnNumber,
        expiryDate: received.expiryDate ?? null,
        unitCost: item.unit_cost,
      });
      await connection.execute(
        "INSERT INTO inventory (branch_id, product_id, on_hand) VALUES (?, ?, 0) ON DUPLICATE KEY UPDATE product_id = VALUES(product_id)",
        [user.branchId, item.product_id],
      );
      const [inventoryRows] = await connection.execute<InventoryRow[]>(
        "SELECT product_id, on_hand, reserved FROM inventory WHERE branch_id = ? AND product_id = ? FOR UPDATE",
        [user.branchId, item.product_id],
      );
      if (!inventoryRows[0]) throw new Error("Inventory row could not be locked.");
      const next = new Decimal(inventoryRows[0].on_hand).plus(received.quantity);
      const [productRows] = await connection.execute<Array<RowDataPacket & { purchase_price: string | null }>>(
        "SELECT purchase_price FROM products WHERE id = ? FOR UPDATE",
        [item.product_id],
      );
      if (!productRows[0]) throw new Error("Received product could not be locked.");
      const oldQuantity = new Decimal(inventoryRows[0].on_hand);
      const receivedQuantity = new Decimal(received.quantity);
      const oldCost = productRows[0].purchase_price ? new Decimal(productRows[0].purchase_price) : null;
      const weightedCost = oldCost && oldQuantity.greaterThan(0)
        ? oldQuantity.times(oldCost).plus(receivedQuantity.times(item.unit_cost))
          .dividedBy(oldQuantity.plus(receivedQuantity)).toDecimalPlaces(2)
        : new Decimal(item.unit_cost);
      await connection.execute("UPDATE products SET purchase_price = ? WHERE id = ?", [
        weightedCost.toFixed(2), item.product_id,
      ]);
      await connection.execute(
        "UPDATE inventory SET on_hand = ? WHERE branch_id = ? AND product_id = ?",
        [next.toFixed(3), user.branchId, item.product_id],
      );
      await connection.execute(
        `INSERT INTO stock_movements (branch_id, product_id, movement_type, quantity, reference, created_by)
         VALUES (?, ?, 'receipt', ?, ?, ?)`,
        [user.branchId, item.product_id, received.quantity, grnNumber, user.id],
      );
    }
    const [incompleteRows] = await connection.execute<Array<RowDataPacket & { count: number }>>(
      "SELECT COUNT(*) AS count FROM purchase_order_items WHERE purchase_order_id = ? AND quantity_received < quantity_ordered",
      [orderId],
    );
    remainingItems = Number(incompleteRows[0]?.count ?? 0);
    const nextStatus = remainingItems === 0 ? "fully_received" : "partially_received";
    await connection.execute("UPDATE purchase_orders SET status = ? WHERE id = ?", [nextStatus, orderId]);
    if (linkedRequest) {
      const requestStatus = remainingItems === 0 ? "fully_received" : "partially_received";
      await connection.execute("UPDATE purchase_requests SET status = ? WHERE id = ?", [requestStatus, linkedRequest.id]);
      await connection.execute(
        `INSERT INTO purchase_request_notifications (recipient_user_id, request_id, event_type, message)
         VALUES (?, ?, 'received', ?)`,
        [linkedRequest.requested_by, linkedRequest.id, `${order.order_number} for request ${linkedRequest.request_number} has a new goods receipt.`],
      );
      if (remainingItems === 0) {
        await connection.execute(
          `INSERT INTO purchase_request_notifications (recipient_user_id, request_id, event_type, message)
           VALUES (?, ?, 'completed', ?)`,
          [linkedRequest.requested_by, linkedRequest.id, `Purchase order ${order.order_number} has been fully received.`],
        );
      }
      await connection.execute(
        `INSERT INTO purchase_audit_logs
           (request_id, purchase_order_id, goods_received_note_id, actor_id, action, details)
         VALUES (?, ?, ?, ?, 'goods_received', ?)`,
        [linkedRequest.id, orderId, grnId, user.id, JSON.stringify({
          reference: grnNumber, orderStatus: nextStatus,
          items: input.items.map((item) => ({ purchaseOrderItemId: item.purchaseOrderItemId, quantity: item.quantity })),
        })],
      );
    } else {
      await connection.execute(
        `INSERT INTO purchase_audit_logs
           (purchase_order_id, goods_received_note_id, actor_id, action, details)
         VALUES (?, ?, ?, 'goods_received', ?)`,
        [orderId, grnId, user.id, JSON.stringify({
          reference: grnNumber, orderStatus: nextStatus,
          items: input.items.map((item) => ({ purchaseOrderItemId: item.purchaseOrderItemId, quantity: item.quantity })),
        })],
      );
    }
    await writeAudit(connection, user.id, "purchase_order.received", "purchase_order", orderId, { grnNumber, status: nextStatus });
    return { id: grnId, reference: grnNumber, orderStatus: nextStatus };
  });
}

export async function listCustomers(search: string) {
  return query<Array<{ id: number; name: string; phone: string | null; email: string | null; address: string | null; created_at: Date; sales_count: number; lifetime_value: string } & RowDataPacket>>(
    `SELECT c.id, c.name, c.phone, c.email, c.address, c.created_at, COUNT(s.id) AS sales_count,
            COALESCE(SUM(CASE WHEN s.status = 'completed' THEN s.total ELSE 0 END), 0) AS lifetime_value
     FROM customers c LEFT JOIN sales s ON s.customer_id = c.id
     WHERE (? = '' OR c.name LIKE CONCAT('%', ?, '%') OR c.phone = ?)
     GROUP BY c.id ORDER BY c.name LIMIT 250`,
    [search, search, search],
  );
}

export async function createCustomer(input: z.infer<typeof customerSchema>, user: OperationUser) {
  try {
    return await withTransaction(async (connection) => {
      const [result] = await connection.execute(
        "INSERT INTO customers (name, phone, email, address) VALUES (?, ?, ?, ?)",
        [input.name, input.phone || null, input.email || null, input.address || null],
      );
      const id = (result as { insertId: number }).insertId;
      await writeAudit(connection, user.id, "customer.created", "customer", id, { name: input.name });
      return { id, name: input.name };
    });
  } catch (error) {
    throw error;
  }
}

export async function updateCustomer(id: number, input: z.infer<typeof updateCustomerSchema>, user: OperationUser) {
  return withTransaction(async (connection) => {
    const [customers] = await connection.execute<Array<{ id: number } & RowDataPacket>>(
      "SELECT id FROM customers WHERE id = ? FOR UPDATE",
      [id],
    );
    if (!customers[0]) throw new HttpError(404, "Customer not found.");

    const assignments: string[] = [];
    const values: Array<string | null> = [];
    const add = (column: string, value: string | undefined) => {
      if (value === undefined) return;
      assignments.push(`${column} = ?`);
      values.push(value || null);
    };
    add("name", input.name);
    add("phone", input.phone);
    add("email", input.email);
    add("address", input.address);
    await connection.execute(`UPDATE customers SET ${assignments.join(", ")} WHERE id = ?`, [...values, id]);
    await writeAudit(connection, user.id, "customer.updated", "customer", id, { fields: Object.keys(input) });
    return { id, updated: true };
  });
}

export async function deleteCustomer(id: number, user: OperationUser) {
  return withTransaction(async (connection) => {
    const [customers] = await connection.execute<Array<{ id: number; name: string } & RowDataPacket>>(
      "SELECT id, name FROM customers WHERE id = ? FOR UPDATE",
      [id],
    );
    if (!customers[0]) throw new HttpError(404, "Customer not found.");
    const [sales] = await connection.execute<Array<{ total: number } & RowDataPacket>>(
      "SELECT COUNT(*) AS total FROM sales WHERE customer_id = ?",
      [id],
    );
    const [heldSales] = await connection.execute<Array<{ total: number } & RowDataPacket>>(
      "SELECT COUNT(*) AS total FROM held_sales WHERE customer_id = ?",
      [id],
    );
    const [notifications] = await connection.execute<Array<{ total: number } & RowDataPacket>>(
      "SELECT COUNT(*) AS total FROM notifications WHERE customer_id = ?",
      [id],
    );
    const linkedRecords = [
      Number(sales[0]?.total ?? 0) > 0
        ? `${Number(sales[0].total)} sale${Number(sales[0].total) === 1 ? "" : "s"}`
        : "",
      Number(heldSales[0]?.total ?? 0) > 0
        ? `${Number(heldSales[0].total)} held sale${Number(heldSales[0].total) === 1 ? "" : "s"}`
        : "",
      Number(notifications[0]?.total ?? 0) > 0
        ? `${Number(notifications[0].total)} notification${Number(notifications[0].total) === 1 ? "" : "s"}`
        : "",
    ].filter(Boolean);
    if (linkedRecords.length) {
      throw new HttpError(409, `Cannot delete this customer because it is linked to ${linkedRecords.join(", ")}. Existing transaction records were preserved.`);
    }
    await connection.execute("DELETE FROM customers WHERE id = ?", [id]);
    await writeAudit(connection, user.id, "customer.deleted", "customer", id, { name: customers[0].name });
    return { id, deleted: true };
  });
}

export async function getActiveShift(user: OperationUser) {
  const rows = await query<Array<{
    id: number; opening_cash: string; opened_at: Date; cashier_id: number; branch_name: string;
    counter_number: string | null; opening_notes: string | null;
  } & RowDataPacket>>(
    `SELECT cs.id, cs.opening_cash, cs.opened_at, cs.cashier_id, cs.counter_number,
            cs.opening_notes, b.name AS branch_name
     FROM cashier_shifts cs JOIN branches b ON b.id = cs.branch_id
     WHERE cs.branch_id = ? AND cs.cashier_id = ? AND cs.status = 'open' LIMIT 1`,
    [user.branchId, user.id],
  );
  if (!rows[0]) return null;
  return {
    id: rows[0].id, openingCash: rows[0].opening_cash,
    openedAt: rows[0].opened_at.toISOString(), branchName: rows[0].branch_name,
    counterNumber: rows[0].counter_number, openingNotes: rows[0].opening_notes,
  };
}

export async function openShift(input: z.infer<typeof openShiftSchema>, user: OperationUser) {
  try {
    return await withTransaction(async (connection) => {
    const [existing] = await connection.execute<Array<RowDataPacket & { id: number }>>(
      "SELECT id FROM cashier_shifts WHERE branch_id = ? AND cashier_id = ? AND status = 'open' FOR UPDATE",
      [user.branchId, user.id],
    );
    if (existing[0]) throw new HttpError(409, "You already have an open shift.");
    const [result] = await connection.execute(
      `INSERT INTO cashier_shifts
         (branch_id, cashier_id, counter_number, opening_cash, opening_notes, opened_at)
       VALUES (?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))`,
      [user.branchId, user.id, input.counterNumber || null, input.openingCash,
        input.openingNotes || null, input.openedAt ? new Date(input.openedAt) : null],
    );
    const id = (result as { insertId: number }).insertId;
    await writeAudit(connection, user.id, "shift.opened", "shift", id, {
      openingCash: input.openingCash, counterNumber: input.counterNumber || null,
      openingNotes: input.openingNotes || null, openedAt: input.openedAt ?? null,
    });
      return { id, openingCash: input.openingCash };
    });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ER_DUP_ENTRY") {
      throw new HttpError(409, "You already have an open shift.");
    }
    throw error;
  }
}

export async function addCashMovement(input: z.infer<typeof cashMovementSchema>, user: OperationUser) {
  return withTransaction(async (connection) => {
    const [shifts] = await connection.execute<Array<RowDataPacket & { id: number }>>(
      "SELECT id FROM cashier_shifts WHERE branch_id = ? AND cashier_id = ? AND status = 'open' FOR UPDATE",
      [user.branchId, user.id],
    );
    const shiftId = shifts[0]?.id;
    if (!shiftId) throw new HttpError(409, "Open a cashier shift before recording drawer movements.");
    const [result] = await connection.execute(
      `INSERT INTO cash_movements
         (shift_id, movement_type, amount, description, reference, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [shiftId, input.type, input.amount, input.description, input.reference || null, user.id],
    );
    const id = (result as { insertId: number }).insertId;
    await writeAudit(connection, user.id, `cash.${input.type}`, "cash_movement", id, {
      amount: input.amount, description: input.description, reference: input.reference || null,
    });
    return { id, shiftId };
  });
}

export async function addCashMovements(
  input: z.infer<typeof cashMovementsBatchSchema>,
  user: OperationUser,
) {
  return withTransaction(async (connection) => {
    const [shifts] = await connection.execute<Array<RowDataPacket & { id: number }>>(
      "SELECT id FROM cashier_shifts WHERE branch_id = ? AND cashier_id = ? AND status = 'open' FOR UPDATE",
      [user.branchId, user.id],
    );
    const shiftId = shifts[0]?.id;
    if (!shiftId) throw new HttpError(409, "Open a cashier shift before recording drawer movements.");
    const saved = [];
    for (const item of input.items) {
      const [result] = await connection.execute(
        `INSERT INTO cash_movements
           (shift_id, movement_type, amount, description, reference, created_by)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [shiftId, item.type, item.amount, item.description, item.reference || null, user.id],
      );
      const id = (result as { insertId: number }).insertId;
      await writeAudit(connection, user.id, `cash.${item.type}`, "cash_movement", id, {
        amount: item.amount, description: item.description, reference: item.reference || null,
      });
      saved.push({ id, type: item.type, amount: item.amount });
    }
    return { shiftId, movements: saved };
  });
}

type ShiftRecordRow = RowDataPacket & {
  id: number; branch_id: number; cashier_id: number; cashier_name: string; counter_number: string | null;
  opening_cash: string; opening_notes: string | null; opened_at: Date; closed_at: Date | null; status: "open" | "closed";
  closing_expected: string | null; closing_actual: string | null; closing_notes: string | null;
  closed_by_name: string | null; reviewed_by_name: string | null; reviewed_at: Date | null;
  investigation_notes: string | null; total_sales: string; transaction_count: number;
  cash_sales: string; cash_in: string; cash_out: string; cash_refunds: string; cash_expenses: string;
};

function canReviewShiftReconciliation(user: OperationUser): boolean {
  return user.roles.includes("admin");
}

function canViewBranchShiftRecords(user: OperationUser): boolean {
  return user.roles.some((role) => ["admin", "manager"].includes(role));
}

async function loadShiftRecords(user: OperationUser, shiftId?: number) {
  const canViewBranch = canViewBranchShiftRecords(user);
  const conditions = ["cs.branch_id = ?"];
  const parameters: number[] = [user.branchId];
  if (!canViewBranch) {
    conditions.push("cs.cashier_id = ?");
    parameters.push(user.id);
  }
  if (shiftId !== undefined) {
    conditions.push("cs.id = ?");
    parameters.push(shiftId);
  }
  return query<ShiftRecordRow[]>(
    `SELECT cs.id, cs.branch_id, cs.cashier_id, u.name AS cashier_name, cs.counter_number,
            cs.opening_cash, cs.opening_notes, cs.opened_at, cs.closed_at, cs.status,
            cs.closing_expected, cs.closing_actual, cs.closing_notes,
            closer.name AS closed_by_name, reviewer.name AS reviewed_by_name,
            cs.reviewed_at, cs.investigation_notes,
            COALESCE(sales.total_sales, 0) AS total_sales,
            COALESCE(sales.transaction_count, 0) AS transaction_count,
            COALESCE(pay.cash_sales, 0) AS cash_sales,
            COALESCE(mov.cash_in, 0) AS cash_in, COALESCE(mov.cash_out, 0) AS cash_out,
            COALESCE(ref.cash_refunds, 0) AS cash_refunds,
            COALESCE(exp.cash_expenses, 0) AS cash_expenses
     FROM cashier_shifts cs
     JOIN users u ON u.id = cs.cashier_id
     LEFT JOIN users closer ON closer.id = cs.closed_by
     LEFT JOIN users reviewer ON reviewer.id = cs.reviewed_by
     LEFT JOIN (
       SELECT shift_id, SUM(total) AS total_sales, COUNT(*) AS transaction_count
       FROM sales WHERE status = 'completed' AND shift_id IS NOT NULL GROUP BY shift_id
     ) sales ON sales.shift_id = cs.id
     LEFT JOIN (
       SELECT s.shift_id, SUM(sp.amount) AS cash_sales
       FROM sales s JOIN sale_payments sp ON sp.sale_id = s.id
       WHERE s.status = 'completed' AND sp.status = 'completed' AND sp.method = 'cash' AND s.shift_id IS NOT NULL
       GROUP BY s.shift_id
     ) pay ON pay.shift_id = cs.id
     LEFT JOIN (
       SELECT s.shift_id, SUM(r.total) AS cash_refunds
       FROM refunds r JOIN sales s ON s.id = r.sale_id
       WHERE r.status = 'completed' AND s.shift_id IS NOT NULL GROUP BY s.shift_id
     ) ref ON ref.shift_id = cs.id
     LEFT JOIN (
       SELECT shift_id,
              SUM(CASE WHEN movement_type = 'deposit' THEN amount ELSE 0 END) AS cash_in,
              SUM(CASE WHEN movement_type = 'withdrawal' THEN amount ELSE 0 END) AS cash_out
       FROM cash_movements GROUP BY shift_id
     ) mov ON mov.shift_id = cs.id
     LEFT JOIN (
       SELECT shift_id, SUM(amount) AS cash_expenses
       FROM expenses WHERE payment_method = 'cash' AND status = 'approved'
       GROUP BY shift_id
     ) exp ON exp.shift_id = cs.id
     WHERE ${conditions.join(" AND ")}
     ORDER BY cs.opened_at DESC, cs.id DESC
     ${shiftId === undefined ? "" : "LIMIT 1"}`,
    parameters,
  );
}

function mapShiftRecord(row: ShiftRecordRow, user: OperationUser) {
  const calculatedExpected = calculateShiftExpectedCash({
    openingCash: row.opening_cash,
    cashSales: row.cash_sales,
    cashIn: row.cash_in,
    cashOut: row.cash_out,
    cashRefunds: row.cash_refunds,
    cashExpenses: row.cash_expenses,
  });
  const expectedCash = row.closing_expected ?? calculatedExpected;
  const difference = row.closing_actual === null
    ? null
    : new Decimal(row.closing_actual).minus(expectedCash).toDecimalPlaces(2).toFixed(2);
  const shift = {
    id: row.id,
    shiftNumber: `SH-${String(row.id).padStart(6, "0")}`,
    cashierId: row.cashier_id,
    cashier: row.cashier_name,
    register: row.counter_number,
    openingCash: row.opening_cash,
    openingNotes: row.opening_notes,
    openedAt: row.opened_at.toISOString(),
    closedAt: row.closed_at?.toISOString() ?? null,
    status: row.status,
    totalSales: row.total_sales,
    transactionCount: Number(row.transaction_count),
    cashSales: row.cash_sales,
    actualCash: row.closing_actual,
    closingNotes: row.closing_notes,
  };
  if (!canReviewShiftReconciliation(user)) return shift;
  return {
    ...shift,
    cashIn: row.cash_in,
    cashOut: row.cash_out,
    cashRefunds: row.cash_refunds,
    cashExpenses: row.cash_expenses,
    expectedCash,
    difference,
    closedBy: row.closed_by_name,
    reviewedBy: row.reviewed_by_name,
    reviewedAt: row.reviewed_at?.toISOString() ?? null,
    investigationNotes: row.investigation_notes,
  };
}

export async function listShiftRecords(user: OperationUser) {
  const rows = await loadShiftRecords(user);
  const shifts = rows.map((row) => mapShiftRecord(row, user));
  const sum = (field: "cashSales" | "totalSales") =>
    shifts.reduce((total, shift) => total.plus(shift[field]), new Decimal(0)).toDecimalPlaces(2).toFixed(2);
  const activeShifts = shifts.filter((shift) => shift.status === "open").length;
  return {
    shifts,
    metrics: {
      activeShifts,
      totalCashSales: sum("cashSales"),
      totalShiftSales: sum("totalSales"),
      cashIn: rows.reduce((total, row) => total.plus(row.cash_in), new Decimal(0)).toDecimalPlaces(2).toFixed(2),
      cashOut: rows.reduce((total, row) => total.plus(row.cash_out), new Decimal(0)).toDecimalPlaces(2).toFixed(2),
      pendingReconciliation: activeShifts,
      closedShifts: shifts.filter((shift) => shift.status === "closed").length,
    },
  };
}

export async function getShiftRecordDetails(id: number, user: OperationUser) {
  const rows = await loadShiftRecords(user, id);
  if (!rows[0]) throw new HttpError(404, "Cashier shift not found.");
  const movements = await query<Array<RowDataPacket & {
    id: number; movement_type: "deposit" | "withdrawal"; amount: string; description: string;
    reference: string | null; created_by_name: string; created_at: Date;
  }>>(
    `SELECT cm.id, cm.movement_type, cm.amount, cm.description, cm.reference,
            u.name AS created_by_name, cm.created_at
     FROM cash_movements cm JOIN users u ON u.id = cm.created_by
     WHERE cm.shift_id = ? ORDER BY cm.created_at DESC, cm.id DESC`,
    [id],
  );
  return {
    shift: mapShiftRecord(rows[0], user),
    movements: movements.map((movement) => ({
      id: movement.id, type: movement.movement_type, amount: movement.amount,
      reason: movement.description, reference: movement.reference,
      recordedBy: movement.created_by_name, createdAt: movement.created_at.toISOString(),
    })),
  };
}

export async function getShiftCloseSummary(user: OperationUser) {
  const shifts = await query<Array<{
    id: number; opening_cash: string;
  } & RowDataPacket>>(
    "SELECT id, opening_cash FROM cashier_shifts WHERE branch_id = ? AND cashier_id = ? AND status = 'open' LIMIT 1",
    [user.branchId, user.id],
  );
  if (!shifts[0]) throw new HttpError(409, "There is no open cashier shift.");
  const shiftId = shifts[0].id;
  const totals = await query<Array<{
    total_sales: string; transaction_count: number;
  } & RowDataPacket>>(
    "SELECT COALESCE(SUM(total), 0) AS total_sales, COUNT(*) AS transaction_count FROM sales WHERE shift_id = ? AND status = 'completed'",
    [shiftId],
  );
  const payments = await query<Array<{
    cash_sales: string; card_sales: string; mobile_sales: string; bank_transfer_sales: string; credit_sales: string;
  } & RowDataPacket>>(
    `SELECT
       COALESCE(SUM(CASE WHEN sp.method = 'cash' THEN sp.amount ELSE 0 END), 0) AS cash_sales,
       COALESCE(SUM(CASE WHEN sp.method = 'card' THEN sp.amount ELSE 0 END), 0) AS card_sales,
       COALESCE(SUM(CASE WHEN sp.method = 'mpesa' THEN sp.amount ELSE 0 END), 0) AS mobile_sales,
       COALESCE(SUM(CASE WHEN sp.method = 'bank_transfer' THEN sp.amount ELSE 0 END), 0) AS bank_transfer_sales,
       COALESCE(SUM(CASE WHEN sp.method = 'credit' THEN sp.amount ELSE 0 END), 0) AS credit_sales
     FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id
     WHERE s.shift_id = ? AND s.status = 'completed' AND sp.status = 'completed'`,
    [shiftId],
  );
  const refunds = await query<Array<{ refunds: string } & RowDataPacket>>(
    `SELECT COALESCE(SUM(r.total), 0) AS refunds
     FROM refunds r JOIN sales s ON s.id = r.sale_id
     WHERE r.branch_id = ? AND s.shift_id = ? AND r.status = 'completed'`,
    [user.branchId, shiftId],
  );
  const cashMovements = await query<Array<{ deposits: string; withdrawals: string } & RowDataPacket>>(
    `SELECT COALESCE(SUM(CASE WHEN movement_type='deposit' THEN amount ELSE 0 END),0) AS deposits,
            COALESCE(SUM(CASE WHEN movement_type='withdrawal' THEN amount ELSE 0 END),0) AS withdrawals
     FROM cash_movements WHERE shift_id=?`,
    [shiftId],
  );
  const expenses = await query<Array<{ amount: string } & RowDataPacket>>(
    "SELECT COALESCE(SUM(amount),0) AS amount FROM expenses WHERE shift_id=? AND payment_method='cash' AND status='approved'",
    [shiftId],
  );
  const expected = calculateShiftExpectedCash({
    openingCash: shifts[0].opening_cash,
    cashSales: payments[0]?.cash_sales ?? "0.00",
    cashIn: cashMovements[0]?.deposits ?? "0.00",
    cashOut: cashMovements[0]?.withdrawals ?? "0.00",
    cashRefunds: refunds[0]?.refunds ?? "0.00",
    cashExpenses: expenses[0]?.amount ?? "0.00",
  });
  const summary = {
    totalSales: totals[0]?.total_sales ?? "0.00",
    cashSales: payments[0]?.cash_sales ?? "0.00",
    cardSales: payments[0]?.card_sales ?? "0.00",
    mobileMoneySales: payments[0]?.mobile_sales ?? "0.00",
    otherPaymentSales: new Decimal(payments[0]?.bank_transfer_sales ?? "0.00")
      .plus(payments[0]?.credit_sales ?? "0.00").toDecimalPlaces(2).toFixed(2),
    transactionCount: Number(totals[0]?.transaction_count ?? 0),
  };
  if (!canReviewShiftReconciliation(user)) return summary;
  return {
    ...summary,
    openingCash: shifts[0].opening_cash,
    refunds: refunds[0]?.refunds ?? "0.00",
    cashIn: cashMovements[0]?.deposits ?? "0.00",
    cashOut: cashMovements[0]?.withdrawals ?? "0.00",
    cashExpenses: expenses[0]?.amount ?? "0.00",
    expectedCash: expected,
  };
}

export async function closeShift(input: z.infer<typeof closeShiftSchema>, user: OperationUser) {
  return withTransaction(async (connection) => {
    const [shifts] = await connection.execute<Array<RowDataPacket & { id: number; opening_cash: string }>>(
      "SELECT id, opening_cash FROM cashier_shifts WHERE branch_id = ? AND cashier_id = ? AND status = 'open' FOR UPDATE",
      [user.branchId, user.id],
    );
    const shift = shifts[0];
    if (!shift) throw new HttpError(409, "There is no open cashier shift.");
    const [pendingMpesaPayments] = await connection.execute<Array<RowDataPacket & { id: string }>>(
      `SELECT id FROM mpesa_payment_requests
       WHERE shift_id = ? AND status IN ('created', 'requesting', 'pending', 'verifying', 'unknown')
       LIMIT 1 FOR UPDATE`,
      [shift.id],
    );
    if (pendingMpesaPayments.length) {
      throw new HttpError(409, "Resolve the pending M-Pesa payment before closing this shift.");
    }
    const [cashSales] = await connection.execute<Array<RowDataPacket & { amount: string }>>(
      `SELECT COALESCE(SUM(sp.amount), 0) AS amount FROM sale_payments sp
       JOIN sales s ON s.id = sp.sale_id
       WHERE s.shift_id = ? AND s.status = 'completed' AND sp.method = 'cash' AND sp.status = 'completed'`,
      [shift.id],
    );
    const [cashMovements] = await connection.execute<Array<RowDataPacket & { deposits: string; withdrawals: string }>>(
      `SELECT COALESCE(SUM(CASE WHEN movement_type = 'deposit' THEN amount ELSE 0 END), 0) AS deposits,
              COALESCE(SUM(CASE WHEN movement_type = 'withdrawal' THEN amount ELSE 0 END), 0) AS withdrawals
       FROM cash_movements WHERE shift_id = ?`,
      [shift.id],
    );
    const [cashExpenses] = await connection.execute<Array<RowDataPacket & { amount: string }>>(
      "SELECT COALESCE(SUM(amount), 0) AS amount FROM expenses WHERE shift_id = ? AND payment_method = 'cash' AND status = 'approved'",
      [shift.id],
    );
    const [cashRefunds] = await connection.execute<Array<RowDataPacket & { amount: string }>>(
      `SELECT COALESCE(SUM(r.total), 0) AS amount FROM refunds r
       JOIN sales s ON s.id = r.sale_id
       WHERE s.shift_id = ? AND s.status = 'completed' AND r.status = 'completed'`,
      [shift.id],
    );
    const expected = calculateShiftExpectedCash({
      openingCash: shift.opening_cash,
      cashSales: cashSales[0]?.amount ?? "0.00",
      cashIn: cashMovements[0]?.deposits ?? "0.00",
      cashOut: cashMovements[0]?.withdrawals ?? "0.00",
      cashRefunds: cashRefunds[0]?.amount ?? "0.00",
      cashExpenses: cashExpenses[0]?.amount ?? "0.00",
    });
    const actual = new Decimal(input.actualCash);
    const variance = actual.minus(expected).toDecimalPlaces(2);
    await connection.execute(
      `UPDATE cashier_shifts
       SET closing_expected = ?, closing_actual = ?, closing_notes = ?, closed_by = ?,
           status = 'closed', closed_at = NOW()
       WHERE id = ?`,
      [expected, actual.toFixed(2), input.closingNotes || null, user.id, shift.id],
    );
    await writeAudit(connection, user.id, "shift.closed", "shift", shift.id, {
      expected, actual: actual.toFixed(2), variance: variance.toFixed(2),
      closingNotes: input.closingNotes || null,
    });
    if (!canReviewShiftReconciliation(user)) return { id: shift.id, message: "Shift closed successfully." };
    return { id: shift.id, expected, actual: actual.toFixed(2), variance: variance.toFixed(2) };
  });
}

export async function saveShiftInvestigationNotes(
  shiftId: number,
  input: z.infer<typeof shiftInvestigationSchema>,
  user: OperationUser,
) {
  if (!canReviewShiftReconciliation(user)) throw new HttpError(403, "Administrator access is required to review shift reconciliation.");
  return withTransaction(async (connection) => {
    const [shifts] = await connection.execute<Array<RowDataPacket & { id: number }>>(
      "SELECT id FROM cashier_shifts WHERE id = ? AND branch_id = ? AND status = 'closed' FOR UPDATE",
      [shiftId, user.branchId],
    );
    if (!shifts[0]) throw new HttpError(404, "Closed cashier shift not found.");
    await connection.execute(
      "UPDATE cashier_shifts SET investigation_notes = ?, reviewed_by = ?, reviewed_at = NOW() WHERE id = ?",
      [input.investigationNotes, user.id, shiftId],
    );
    await writeAudit(connection, user.id, "shift.reconciliation_reviewed", "shift", shiftId, {
      investigationNotes: input.investigationNotes,
    });
    return { id: shiftId, reviewedBy: user.id, investigationNotes: input.investigationNotes };
  });
}

export async function listExpenses(branchId: number) {
  return query<Array<{
    id: number; amount: string; description: string; payment_method: string; status: string;
    category: string; created_at: Date; created_by_name: string; shift_id: number | null;
  } & RowDataPacket>>(
    `SELECT e.id, e.amount, e.description, e.payment_method, e.status, ec.name AS category,
            e.created_at, u.name AS created_by_name, e.shift_id
     FROM expenses e JOIN expense_categories ec ON ec.id = e.category_id JOIN users u ON u.id = e.created_by
     WHERE e.branch_id = ? ORDER BY e.created_at DESC LIMIT 100`,
    [branchId],
  );
}

export async function createExpense(input: z.infer<typeof expenseSchema>, user: OperationUser) {
  return withTransaction(async (connection) => {
    await connection.execute("INSERT IGNORE INTO expense_categories (name) VALUES (?)", [input.category]);
    const [categoryRows] = await connection.execute<Array<RowDataPacket & { id: number }>>(
      "SELECT id FROM expense_categories WHERE name = ?",
      [input.category],
    );
    if (!categoryRows[0]) throw new Error("Expense category could not be created.");
    const [shifts] = input.paymentMethod === "cash"
      ? await connection.execute<Array<RowDataPacket & { id: number }>>(
        "SELECT id FROM cashier_shifts WHERE branch_id = ? AND cashier_id = ? AND status = 'open' LIMIT 1",
        [user.branchId, user.id],
      )
      : [[] as Array<RowDataPacket & { id: number }>];
    const shiftId = shifts[0]?.id ?? null;
    if (input.paymentMethod === "cash" && !shiftId) throw new HttpError(409, "Cash expenses must be recorded during an open shift.");
    const [result] = await connection.execute(
      "INSERT INTO expenses (branch_id, category_id, shift_id, amount, description, payment_method, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [user.branchId, categoryRows[0].id, shiftId, input.amount, input.description, input.paymentMethod, user.id],
    );
    const id = (result as { insertId: number }).insertId;
    await writeAudit(connection, user.id, "expense.created", "expense", id, { amount: input.amount, status: "pending" });
    return { id, status: "pending" };
  });
}

export async function decideExpense(id: number, decision: "approved" | "rejected", user: OperationUser) {
  return withTransaction(async (connection) => {
    const [expenses] = await connection.execute<Array<RowDataPacket & {
      id: number; status: string; branch_id: number; shift_id: number | null; amount: string; payment_method: string;
    }>>(
      "SELECT id, status, branch_id, shift_id, amount, payment_method FROM expenses WHERE id = ? FOR UPDATE",
      [id],
    );
    const expense = expenses[0];
    if (!expense || expense.branch_id !== user.branchId) throw new HttpError(404, "Expense not found.");
    if (expense.status !== "pending") throw new HttpError(409, "This expense has already been reviewed.");
    if (decision === "approved" && expense.payment_method === "cash" && expense.shift_id) {
      const [shifts] = await connection.execute<Array<RowDataPacket & { status: string }>>(
        "SELECT status FROM cashier_shifts WHERE id = ? FOR UPDATE",
        [expense.shift_id],
      );
      if (shifts[0]?.status !== "open") throw new HttpError(409, "Cash expenses must be approved before the shift is closed.");
    }
    await connection.execute("UPDATE expenses SET status = ?, approved_by = ? WHERE id = ?", [decision, user.id, id]);
    await writeAudit(connection, user.id, `expense.${decision}`, "expense", id, { amount: expense.amount });
    return { id, status: decision };
  });
}

export async function createRefund(
  saleId: number,
  input: z.infer<typeof refundSchema>,
  user: OperationUser,
) {
  return withTransaction(async (connection) => {
    const [sales] = await connection.execute<Array<RowDataPacket & {
      id: number; branch_id: number; cashier_id: number; status: string; receipt_number: string;
    }>>(
      "SELECT id, branch_id, cashier_id, status, receipt_number FROM sales WHERE id = ? FOR UPDATE",
      [saleId],
    );
    const sale = sales[0];
    if (!sale || !canAccessTransaction(user, sale.branch_id, sale.cashier_id)) {
      throw new HttpError(404, "Sale not found.");
    }
    if (sale.status !== "completed") throw new HttpError(409, "Only completed sales can be returned.");

    const refundNumber = `RF-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const refundLines: Array<{
      saleItemId: number; productId: number; quantity: Decimal; amount: Decimal; netAmount: Decimal; name: string;
    }> = [];
    for (const requested of input.items) {
      const [rows] = await connection.execute<Array<RowDataPacket & {
        id: number; product_id: number; name_snapshot: string; quantity: string;
        line_total: string; net_total: string; refunded: string; refunded_amount: string; refunded_net: string;
      }>>(
        `SELECT si.id, si.product_id, si.name_snapshot, si.quantity, si.line_total, si.net_total,
                COALESCE((SELECT SUM(ri.quantity) FROM refund_items ri WHERE ri.sale_item_id = si.id), 0) AS refunded,
                COALESCE((SELECT SUM(ri.amount) FROM refund_items ri WHERE ri.sale_item_id = si.id), 0) AS refunded_amount,
                COALESCE((SELECT SUM(ri.net_amount) FROM refund_items ri WHERE ri.sale_item_id = si.id), 0) AS refunded_net
         FROM sale_items si WHERE si.id = ? AND si.sale_id = ? FOR UPDATE`,
        [requested.saleItemId, saleId],
      );
      const line = rows[0];
      if (!line) throw new HttpError(404, "Sale line not found.");
      const refundQuantity = new Decimal(requested.quantity);
      const refundAmount = calculateRefundAmount(
        line.line_total, line.quantity, String(line.refunded), String(line.refunded_amount), requested.quantity,
      );
      const refundNetAmount = calculateRefundAmount(
        line.net_total, line.quantity, String(line.refunded), String(line.refunded_net), requested.quantity,
      );
      refundLines.push({
        saleItemId: line.id, productId: line.product_id, quantity: refundQuantity,
        amount: refundAmount, netAmount: refundNetAmount, name: line.name_snapshot,
      });
    }
    const total = refundLines.reduce((sum, line) => sum.plus(line.amount), new Decimal(0)).toDecimalPlaces(2);
    const [result] = await connection.execute(
      "INSERT INTO refunds (sale_id, branch_id, refund_number, reason, total, status, created_by) VALUES (?, ?, ?, ?, ?, 'completed', ?)",
      [saleId, sale.branch_id, refundNumber, input.reason, total.toFixed(2), user.id],
    );
    const refundId = (result as { insertId: number }).insertId;
    for (const line of refundLines) {
      await connection.execute(
        "INSERT INTO refund_items (refund_id, sale_item_id, product_id, quantity, amount, net_amount) VALUES (?, ?, ?, ?, ?, ?)",
        [refundId, line.saleItemId, line.productId, line.quantity.toFixed(3), line.amount.toFixed(2), line.netAmount.toFixed(2)],
      );
      await restoreSaleBatches(connection, sale.branch_id, line.productId, line.saleItemId, line.quantity);
      await connection.execute(
        "INSERT INTO inventory (branch_id, product_id, on_hand) VALUES (?, ?, 0) ON DUPLICATE KEY UPDATE product_id = VALUES(product_id)",
        [sale.branch_id, line.productId],
      );
      const [stockRows] = await connection.execute<InventoryRow[]>(
        "SELECT product_id, on_hand, reserved FROM inventory WHERE branch_id = ? AND product_id = ? FOR UPDATE",
        [sale.branch_id, line.productId],
      );
      if (!stockRows[0]) throw new Error("Inventory row could not be locked.");
      const newOnHand = new Decimal(stockRows[0].on_hand).plus(line.quantity);
      await connection.execute("UPDATE inventory SET on_hand = ? WHERE branch_id = ? AND product_id = ?", [
        newOnHand.toFixed(3), sale.branch_id, line.productId,
      ]);
      await connection.execute(
        `INSERT INTO stock_movements (branch_id, product_id, movement_type, quantity, reference, created_by)
         VALUES (?, ?, 'return', ?, ?, ?)`,
        [sale.branch_id, line.productId, line.quantity.toFixed(3), refundNumber, user.id],
      );
    }
    await writeAudit(connection, user.id, "sale.refunded", "sale", saleId, {
      refundNumber, reason: input.reason, total: total.toFixed(2), receiptNumber: sale.receipt_number,
    });
    return { id: refundId, refundNumber, total: total.toFixed(2), status: "completed" };
  });
}

export async function cancelPendingSale(
  saleId: number,
  input: z.infer<typeof cancelSaleSchema>,
  user: OperationUser,
) {
  return withTransaction(async (connection) => {
    const [sales] = await connection.execute<Array<RowDataPacket & {
      id: number; branch_id: number; cashier_id: number; status: string; receipt_number: string;
    }>>(
      "SELECT id, branch_id, cashier_id, status, receipt_number FROM sales WHERE id = ? FOR UPDATE",
      [saleId],
    );
    const sale = sales[0];
    if (!sale || !canAccessTransaction(user, sale.branch_id, sale.cashier_id)) {
      throw new HttpError(404, "Sale not found.");
    }
    if (sale.status !== "pending_payment") {
      throw new HttpError(409, "Only pending-payment transactions with no completed stock or payment activity can be cancelled.");
    }
    const [payments] = await connection.execute<Array<RowDataPacket & { count: number }>>(
      "SELECT COUNT(*) AS count FROM sale_payments WHERE sale_id = ? AND status = 'completed'",
      [saleId],
    );
    const [stockMovements] = await connection.execute<Array<RowDataPacket & { count: number }>>(
      "SELECT COUNT(*) AS count FROM stock_movements WHERE sale_id = ? AND movement_type = 'sale'",
      [saleId],
    );
    if (Number(payments[0]?.count ?? 0) > 0 || Number(stockMovements[0]?.count ?? 0) > 0) {
      throw new HttpError(409, "This transaction has completed payment or stock activity and cannot be cancelled.");
    }
    const [updated] = await connection.execute(
      "UPDATE sales SET status = 'cancelled' WHERE id = ? AND status = 'pending_payment'",
      [saleId],
    );
    if ((updated as { affectedRows: number }).affectedRows !== 1) {
      throw new HttpError(409, "This transaction could not be cancelled.");
    }
    await writeAudit(connection, user.id, "sale.cancelled", "sale", saleId, {
      receiptNumber: sale.receipt_number, reason: input.reason,
    });
    return { id: saleId, status: "cancelled" as const };
  });
}

export async function listRefunds(user: OperationUser) {
  const conditions: string[] = [];
  const parameters: number[] = [];
  if (!user.roles.includes("admin")) {
    conditions.push("r.branch_id = ?");
    parameters.push(user.branchId);
    if (user.modules?.includes("transaction_all") !== true) {
      conditions.push("s.cashier_id = ?");
      parameters.push(user.id);
    }
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  return query<Array<{
    id: number; sale_id: number; refund_number: string; reason: string; total: string; created_at: Date;
    receipt_number: string; created_by_name: string;
  } & RowDataPacket>>(
    `SELECT r.id, r.sale_id, r.refund_number, r.reason, r.total, r.created_at,
            s.receipt_number, u.name AS created_by_name
     FROM refunds r JOIN sales s ON s.id = r.sale_id JOIN users u ON u.id = r.created_by
     ${where} ORDER BY r.created_at DESC LIMIT 100`,
    parameters,
  );
}
