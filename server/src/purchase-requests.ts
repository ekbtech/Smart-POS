import { randomUUID } from "node:crypto";
import { Decimal } from "decimal.js";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import type { AuthUser } from "./auth.js";
import { pool, withTransaction } from "./db.js";
import { HttpError } from "./errors.js";

Decimal.set({ precision: 24, rounding: Decimal.ROUND_HALF_UP });

const quantitySchema = z.string().regex(/^\d{1,9}(\.\d{1,3})?$/)
  .refine((value) => new Decimal(value).greaterThan(0), "Quantity must be greater than zero.");
const moneySchema = z.string().regex(/^\d{1,10}(\.\d{1,2})?$/);
const MAX_AMOUNT = new Decimal("9999999999.99");

const requestItemSchema = z.object({
  productId: z.number().int().positive(),
  quantity: quantitySchema,
  unitCost: moneySchema,
  discountAmount: moneySchema.default("0.00"),
}).strict();
const manualOrderItemSchema = z.object({
  productId: z.number().int().positive(),
  quantity: quantitySchema,
  unitCost: moneySchema.refine((value) => new Decimal(value).greaterThan(0), "Unit cost must be greater than zero."),
}).strict();
const manualOrderItemsSchema = z.array(manualOrderItemSchema).min(1).max(100)
  .superRefine((items, context) => {
    if (new Set(items.map((item) => item.productId)).size !== items.length) {
      context.addIssue({ code: "custom", message: "A product may only appear once per order." });
    }
  });

const requestItemsSchema = z.array(requestItemSchema).min(1).max(100)
  .superRefine((items, context) => {
    if (new Set(items.map((item) => item.productId)).size !== items.length) {
      context.addIssue({ code: "custom", message: "A product may only appear once per purchase request." });
    }
  });

export const createPurchaseRequestSchema = z.object({
  supplierId: z.number().int().positive(),
  notes: z.string().trim().max(1000).optional(),
  status: z.enum(["draft", "pending_approval"]).default("draft"),
  items: requestItemsSchema,
}).strict();

export const updatePurchaseRequestSchema = z.object({
  supplierId: z.number().int().positive().nullable(),
  notes: z.string().trim().max(1000).optional(),
  adminComment: z.string().trim().max(1000).optional(),
  items: requestItemsSchema,
}).strict();

export const createManualDraftOrderSchema = z.object({
  supplierId: z.number().int().positive().nullable().optional(),
  notes: z.string().trim().max(1000).optional(),
  status: z.enum(["draft", "pending_approval"]).optional(),
  items: manualOrderItemsSchema,
}).strict();

export const rejectPurchaseRequestSchema = z.object({
  reason: z.string().trim().min(3).max(1000),
}).strict();

export const approvePurchaseRequestSchema = z.object({
  comments: z.string().trim().max(1000).optional(),
}).strict();

type RequestItemInput = z.infer<typeof requestItemSchema>;
type CalculatedItem = RequestItemInput & { taxRate: string };
type ProductSnapshot = {
  id: number;
  sku: string;
  name: string;
  unit: string;
  tax_rate: string;
  is_active: number;
};
type CalculatedLine = {
  productId: number;
  sku: string;
  name: string;
  unit: string;
  quantity: string;
  unitCost: string;
  taxRate: string;
  subtotal: string;
  discountAmount: string;
  taxAmount: string;
  total: string;
};
type RequestRecord = RowDataPacket & {
  id: number;
  request_number: string;
  branch_id: number;
  supplier_id: number | null;
  supplier_name: string | null;
  request_type: "purchase_request" | "manual_order";
  requested_by: number;
  requester_name: string;
  status: string;
  notes: string | null;
  subtotal: string;
  discount: string;
  tax: string;
  total: string;
  submitted_at: Date | null;
  created_at: Date;
  reviewed_by_name: string | null;
  reviewed_at: Date | null;
  rejection_reason: string | null;
  approval_comments: string | null;
  order_number: string | null;
  item_count: number;
  requested_quantity: string;
};

function requireCashier(user: AuthUser) {
  if (!user.roles.includes("cashier")) throw new HttpError(403, "Cashier purchase-request permission required.");
}

function requireAdmin(user: AuthUser) {
  if (!user.roles.includes("admin")) throw new HttpError(403, "Administrator approval permission required.");
}

function decimalAmount(value: Decimal, label: string): string {
  const rounded = value.toDecimalPlaces(2);
  if (rounded.lessThan(0) || rounded.greaterThan(MAX_AMOUNT)) {
    throw new HttpError(400, `${label} exceeds the supported purchase amount.`);
  }
  return rounded.toFixed(2);
}

export function calculatePurchaseRequestTotals(items: CalculatedItem[]) {
  let subtotal = new Decimal(0);
  let discount = new Decimal(0);
  let tax = new Decimal(0);
  let total = new Decimal(0);
  const lines = items.map((item) => {
    const quantity = new Decimal(item.quantity);
    const unitCost = new Decimal(item.unitCost);
    const lineSubtotal = quantity.times(unitCost).toDecimalPlaces(2);
    const lineDiscount = new Decimal(item.discountAmount);
    if (lineDiscount.greaterThan(lineSubtotal)) {
      throw new HttpError(400, "A line discount cannot exceed that line's subtotal.");
    }
    const taxableAmount = lineSubtotal.minus(lineDiscount);
    const lineTax = taxableAmount.times(item.taxRate).dividedBy(100).toDecimalPlaces(2);
    const lineTotal = taxableAmount.plus(lineTax);
    const calculated = {
      productId: item.productId,
      quantity: quantity.toFixed(3),
      unitCost: unitCost.toFixed(2),
      taxRate: new Decimal(item.taxRate).toFixed(2),
      subtotal: decimalAmount(lineSubtotal, "Line subtotal"),
      discountAmount: decimalAmount(lineDiscount, "Line discount"),
      taxAmount: decimalAmount(lineTax, "Line tax"),
      total: decimalAmount(lineTotal, "Line total"),
    };
    subtotal = subtotal.plus(lineSubtotal);
    discount = discount.plus(lineDiscount);
    tax = tax.plus(lineTax);
    total = total.plus(lineTotal);
    return calculated;
  });
  return {
    lines,
    subtotal: decimalAmount(subtotal, "Request subtotal"),
    discount: decimalAmount(discount, "Request discount"),
    tax: decimalAmount(tax, "Request tax"),
    total: decimalAmount(total, "Request total"),
  };
}

async function loadProductSnapshots(
  connection: PoolConnection,
  items: RequestItemInput[],
  existingProductIds: Set<number> = new Set(),
  useProductTaxRate = true,
): Promise<CalculatedLine[]> {
  const ids = items.map((item) => item.productId);
  const [products] = await connection.execute<Array<ProductSnapshot & RowDataPacket>>(
    `SELECT id, sku, name, unit, tax_rate, is_active
     FROM products
     WHERE id IN (${ids.map(() => "?").join(",")}) AND deleted_at IS NULL
     FOR UPDATE`,
    ids,
  );
  const productById = new Map(products.map((product) => [product.id, product]));
  if (products.length !== ids.length) throw new HttpError(404, "One or more selected products are unavailable.");

  const calculated = calculatePurchaseRequestTotals(items.map((item) => {
    const product = productById.get(item.productId)!;
    if (!product.is_active && !existingProductIds.has(item.productId)) {
      throw new HttpError(409, `${product.name} is inactive and cannot be added to a purchase request.`);
    }
    return { ...item, taxRate: useProductTaxRate ? product.tax_rate : "0.00" };
  }));
  return calculated.lines.map((line) => {
    const product = productById.get(line.productId)!;
    return {
      ...line,
      sku: product.sku,
      name: product.name,
      unit: product.unit,
    };
  });
}

async function ensureActiveSupplier(connection: PoolConnection, supplierId: number) {
  const [suppliers] = await connection.execute<Array<RowDataPacket & { id: number }>>(
    "SELECT id FROM suppliers WHERE id = ? AND is_active = TRUE FOR UPDATE",
    [supplierId],
  );
  if (!suppliers[0]) throw new HttpError(404, "Supplier not found or inactive.");
}

async function writePurchaseAudit(
  connection: PoolConnection,
  actorId: number,
  action: string,
  requestId: number | null,
  orderId: number | null,
  details: Record<string, unknown>,
  goodsReceivedNoteId: number | null = null,
) {
  await connection.execute(
    `INSERT INTO purchase_audit_logs
       (request_id, purchase_order_id, goods_received_note_id, actor_id, action, details)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [requestId, orderId, goodsReceivedNoteId, actorId, action, JSON.stringify(details)],
  );
  await connection.execute(
    "INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?)",
    [actorId, `purchase.${action}`, requestId ? "purchase_request" : "purchase_order",
      String(requestId ?? orderId), JSON.stringify(details)],
  );
}

async function addUserNotification(
  connection: PoolConnection,
  recipientId: number,
  requestId: number,
  eventType: "submitted" | "edited" | "approved" | "rejected" | "order_ready" | "received" | "completed",
  message: string,
) {
  await connection.execute(
    `INSERT INTO purchase_request_notifications (recipient_user_id, request_id, event_type, message)
     VALUES (?, ?, ?, ?)`,
    [recipientId, requestId, eventType, message],
  );
}

async function notifyAdministrators(
  connection: PoolConnection,
  requestId: number,
  message: string,
) {
  const [administrators] = await connection.execute<Array<RowDataPacket & { id: number }>>(
    `SELECT DISTINCT u.id
     FROM users u
     JOIN user_roles ur ON ur.user_id = u.id
     JOIN roles r ON r.id = ur.role_id
     WHERE r.name = 'admin' AND u.is_active = TRUE`,
  );
  for (const administrator of administrators) {
    await addUserNotification(connection, administrator.id, requestId, "submitted", message);
  }
}

async function replaceRequestItems(
  connection: PoolConnection,
  requestId: number,
  lines: CalculatedLine[],
) {
  await connection.execute("DELETE FROM purchase_request_items WHERE request_id = ?", [requestId]);
  for (const line of lines) {
    await connection.execute(
      `INSERT INTO purchase_request_items
         (request_id, product_id, sku_snapshot, name_snapshot, unit_snapshot, requested_quantity,
          unit_cost, tax_rate, line_subtotal, discount_amount, tax_amount, line_total)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [requestId, line.productId, line.sku, line.name, line.unit, line.quantity, line.unitCost,
        line.taxRate, line.subtotal, line.discountAmount, line.taxAmount, line.total],
    );
  }
}

function totalsFromLines(lines: CalculatedLine[]) {
  return {
    subtotal: decimalAmount(lines.reduce((sum, line) => sum.plus(line.subtotal), new Decimal(0)), "Request subtotal"),
    discount: decimalAmount(lines.reduce((sum, line) => sum.plus(line.discountAmount), new Decimal(0)), "Request discount"),
    tax: decimalAmount(lines.reduce((sum, line) => sum.plus(line.taxAmount), new Decimal(0)), "Request tax"),
    total: decimalAmount(lines.reduce((sum, line) => sum.plus(line.total), new Decimal(0)), "Request total"),
  };
}

async function saveRequestItemsAndTotals(
  connection: PoolConnection,
  requestId: number,
  lines: CalculatedLine[],
) {
  const totals = totalsFromLines(lines);
  await replaceRequestItems(connection, requestId, lines);
  await connection.execute(
    "UPDATE purchase_requests SET subtotal = ?, discount = ?, tax = ?, total = ? WHERE id = ?",
    [totals.subtotal, totals.discount, totals.tax, totals.total, requestId],
  );
  return totals;
}

function createRequestNumber() {
  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  return `PR-${date}-${randomUUID().slice(0, 8).toUpperCase()}`;
}

function createManualOrderNumber() {
  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  return `PO-${date}-${randomUUID().slice(0, 8).toUpperCase()}`;
}

async function createPendingManualPurchaseOrder(
  connection: PoolConnection,
  input: {
    branchId: number;
    supplierId: number | null;
    orderNumber: string;
    notes: string | null;
    createdBy: number;
    requestId: number;
    items: Array<{ productId: number; quantity: string; unitCost: string }>;
  },
) {
  const [orderResult] = await connection.execute(
    `INSERT INTO purchase_orders
       (branch_id, supplier_id, order_number, status, notes, created_by, purchase_request_id)
     VALUES (?, ?, ?, 'pending_approval', ?, ?, ?)`,
    [input.branchId, input.supplierId, input.orderNumber, input.notes, input.createdBy, input.requestId],
  );
  const orderId = (orderResult as ResultSetHeader).insertId;
  for (const item of input.items) {
    await connection.execute(
      `INSERT INTO purchase_order_items (purchase_order_id, product_id, quantity_ordered, unit_cost)
       VALUES (?, ?, ?, ?)`,
      [orderId, item.productId, item.quantity, item.unitCost],
    );
  }
  return orderId;
}

export async function createManualDraftOrder(
  input: z.infer<typeof createManualDraftOrderSchema>,
  user: AuthUser,
) {
  if (!user.roles.some((role) => ["admin", "cashier", "manager", "procurement_officer"].includes(role))) {
    throw new HttpError(403, "Manual purchase-order permission required.");
  }
  return withTransaction(async (connection) => {
    const supplierId = input.supplierId ?? null;
    if (supplierId !== null) await ensureActiveSupplier(connection, supplierId);
    const requestItems: RequestItemInput[] = input.items.map((item) => ({ ...item, discountAmount: "0.00" }));
    const lines = await loadProductSnapshots(connection, requestItems, new Set(), false);
    const totals = totalsFromLines(lines);
    const status = input.status ?? "pending_approval";
    const orderNumber = createManualOrderNumber();
    const [requestResult] = await connection.execute(
      `INSERT INTO purchase_requests
         (request_number, request_type, branch_id, supplier_id, requested_by, status, notes,
          subtotal, discount, tax, total, submitted_at)
       VALUES (?, 'manual_order', ?, ?, ?, ?, ?, ?, ?, ?, ?, IF(? = 'pending_approval', UTC_TIMESTAMP(3), NULL))`,
      [orderNumber, user.branchId, supplierId, user.id, status, input.notes || null,
        totals.subtotal, totals.discount, totals.tax, totals.total, status],
    );
    const requestId = (requestResult as ResultSetHeader).insertId;
    await replaceRequestItems(connection, requestId, lines);
    let orderId: number | null = null;
    if (status === "pending_approval") {
      orderId = await createPendingManualPurchaseOrder(connection, {
        branchId: user.branchId,
        supplierId,
        orderNumber,
        notes: input.notes || null,
        createdBy: user.id,
        requestId,
        items: lines.map((line) => ({
          productId: line.productId, quantity: line.quantity, unitCost: line.unitCost,
        })),
      });
      await notifyAdministrators(connection, requestId, `${orderNumber} is waiting for administrator approval.`);
    }
    await writePurchaseAudit(connection, user.id,
      status === "draft" ? "manual_order.draft_saved" : "manual_order.submitted",
      requestId, orderId, {
        orderNumber, status, supplierId, notes: input.notes || null, totals,
        items: lines.map((line) => ({
          productId: line.productId, sku: line.sku, name: line.name,
          quantity: line.quantity, unitCost: line.unitCost, total: line.total,
        })),
      });
    return {
      id: requestId, purchaseOrderId: orderId, requestNumber: orderNumber, orderNumber, status, ...totals,
    };
  });
}

export async function listPurchaseRequestCatalogue() {
  const [suppliers, products] = await Promise.all([
    pool.execute<Array<RowDataPacket & { id: number; name: string }>>(
      "SELECT id, name FROM suppliers WHERE is_active = TRUE ORDER BY name LIMIT 500",
    ),
    pool.execute<Array<RowDataPacket & {
      id: number; sku: string; name: string; unit: string; purchase_price: string | null; tax_rate: string;
    }>>(
      `SELECT id, sku, name, unit, purchase_price, tax_rate
       FROM products WHERE is_active = TRUE AND deleted_at IS NULL ORDER BY name LIMIT 2000`,
    ),
  ]);
  return {
    suppliers: suppliers[0].map((supplier) => ({ id: supplier.id, name: supplier.name })),
    products: products[0].map((product) => ({
      id: product.id,
      sku: product.sku,
      name: product.name,
      unit: product.unit,
      purchasePrice: product.purchase_price,
      taxRate: product.tax_rate,
    })),
  };
}

export async function createPurchaseRequest(
  input: z.infer<typeof createPurchaseRequestSchema>,
  user: AuthUser,
) {
  requireCashier(user);
  return withTransaction(async (connection) => {
    await ensureActiveSupplier(connection, input.supplierId);
    const lines = await loadProductSnapshots(connection, input.items);
    const totals = totalsFromLines(lines);
    const requestNumber = createRequestNumber();
    const [result] = await connection.execute(
      `INSERT INTO purchase_requests
         (request_number, branch_id, supplier_id, requested_by, status, notes, subtotal, discount, tax, total, submitted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, IF(? = 'pending_approval', UTC_TIMESTAMP(3), NULL))`,
      [requestNumber, user.branchId, input.supplierId, user.id, input.status, input.notes || null,
        totals.subtotal, totals.discount, totals.tax, totals.total, input.status],
    );
    const requestId = (result as ResultSetHeader).insertId;
    await replaceRequestItems(connection, requestId, lines);
    await writePurchaseAudit(connection, user.id, "request.created", requestId, null, {
      requestNumber, status: input.status, supplierId: input.supplierId, totals,
      items: lines.map((line) => ({
        productId: line.productId, sku: line.sku, name: line.name, quantity: line.quantity,
        unitCost: line.unitCost, discountAmount: line.discountAmount, taxRate: line.taxRate,
      })),
    });
    if (input.status === "pending_approval") {
      await notifyAdministrators(connection, requestId, `${requestNumber} is waiting for administrator approval.`);
      await writePurchaseAudit(connection, user.id, "request.submitted", requestId, null, { requestNumber });
    }
    return { id: requestId, requestNumber, status: input.status, ...totals };
  });
}

export async function submitPurchaseRequest(id: number, user: AuthUser) {
  return withTransaction(async (connection) => {
    const [requests] = await connection.execute<Array<RowDataPacket & {
      id: number; request_number: string; request_type: "purchase_request" | "manual_order"; branch_id: number;
      requested_by: number; status: string; supplier_id: number | null; notes: string | null;
    }>>(
      `SELECT id, request_number, request_type, branch_id, requested_by, status, supplier_id, notes
       FROM purchase_requests WHERE id = ? FOR UPDATE`,
      [id],
    );
    const request = requests[0];
    if (!request || request.requested_by !== user.id || request.branch_id !== user.branchId) {
      throw new HttpError(404, "Purchase request not found.");
    }
    if (request.status !== "draft") throw new HttpError(409, "Only draft purchase requests can be submitted.");
    if (request.request_type === "manual_order") {
      if (!user.roles.some((role) => ["admin", "cashier", "manager", "procurement_officer"].includes(role))) {
        throw new HttpError(403, "Manual purchase-order permission required.");
      }
    } else {
      requireCashier(user);
    }
    if (request.supplier_id !== null) await ensureActiveSupplier(connection, request.supplier_id);
    const [items] = await connection.execute<Array<RowDataPacket & {
      product_id: number | null; requested_quantity: string; unit_cost: string;
    }>>(
      `SELECT product_id, requested_quantity, unit_cost
       FROM purchase_request_items WHERE request_id = ? ORDER BY id FOR UPDATE`,
      [id],
    );
    if (!items.length) throw new HttpError(409, "Add at least one product before submitting the request.");
    let orderId: number | null = null;
    if (request.request_type === "manual_order") {
      const manualOrderItems: Array<{ productId: number; quantity: string; unitCost: string }> = [];
      for (const item of items) {
        if (item.product_id === null) {
          throw new HttpError(409, "The order contains a product that is no longer available.");
        }
        manualOrderItems.push({
          productId: item.product_id, quantity: item.requested_quantity, unitCost: item.unit_cost,
        });
      }
      orderId = await createPendingManualPurchaseOrder(connection, {
        branchId: request.branch_id,
        supplierId: request.supplier_id,
        orderNumber: request.request_number,
        notes: request.notes,
        createdBy: user.id,
        requestId: request.id,
        items: manualOrderItems,
      });
    }
    await connection.execute(
      "UPDATE purchase_requests SET status = 'pending_approval', submitted_at = UTC_TIMESTAMP(3) WHERE id = ?",
      [id],
    );
    const message = `${request.request_number} is waiting for administrator approval.`;
    await notifyAdministrators(connection, id, message);
    await writePurchaseAudit(connection, user.id, "request.submitted", id, orderId, {
      requestNumber: request.request_number, orderNumber: request.request_type === "manual_order" ? request.request_number : null,
    });
    return {
      id, status: "pending_approval", purchaseOrderId: orderId,
      orderNumber: request.request_type === "manual_order" ? request.request_number : null,
    };
  });
}

async function syncApprovedPurchaseOrder(
  connection: PoolConnection,
  requestId: number,
  supplierId: number | null,
  notes: string | undefined,
  lines: CalculatedLine[],
) {
  const [orders] = await connection.execute<Array<RowDataPacket & { id: number; status: string }>>(
    "SELECT id, status FROM purchase_orders WHERE purchase_request_id = ? FOR UPDATE",
    [requestId],
  );
  const order = orders[0];
  if (!order) return null;
  if (!["pending_approval", "approved", "ordered", "partially_received"].includes(order.status)) {
    throw new HttpError(409, "This purchase order can no longer be edited.");
  }
  const [existingItems] = await connection.execute<Array<RowDataPacket & {
    id: number; product_id: number; quantity_ordered: string; quantity_received: string;
  }>>(
    `SELECT id, product_id, quantity_ordered, quantity_received
     FROM purchase_order_items WHERE purchase_order_id = ? FOR UPDATE`,
    [order.id],
  );
  const lineByProduct = new Map(lines.map((line) => [line.productId, line]));
  for (const existing of existingItems) {
    const replacement = lineByProduct.get(existing.product_id);
    if (!replacement) {
      if (new Decimal(existing.quantity_received).greaterThan(0)) {
        throw new HttpError(409, "Products with received quantities cannot be removed from an order.");
      }
      await connection.execute("DELETE FROM purchase_order_items WHERE id = ?", [existing.id]);
      continue;
    }
    if (new Decimal(replacement.quantity).lessThan(existing.quantity_received)) {
      throw new HttpError(409, "An order quantity cannot be lower than the quantity already received.");
    }
    await connection.execute(
      "UPDATE purchase_order_items SET quantity_ordered = ?, unit_cost = ? WHERE id = ?",
      [replacement.quantity, replacement.unitCost, existing.id],
    );
    lineByProduct.delete(existing.product_id);
  }
  for (const line of lineByProduct.values()) {
    await connection.execute(
      `INSERT INTO purchase_order_items
         (purchase_order_id, product_id, quantity_ordered, unit_cost)
       VALUES (?, ?, ?, ?)`,
      [order.id, line.productId, line.quantity, line.unitCost],
    );
  }
  await connection.execute(
    "UPDATE purchase_orders SET supplier_id = ?, notes = ? WHERE id = ?",
    [supplierId, notes || null, order.id],
  );
  const [receiptTotals] = await connection.execute<Array<RowDataPacket & {
    outstanding_lines: number; received_quantity: string;
  }>>(
    `SELECT SUM(quantity_received < quantity_ordered) AS outstanding_lines,
            COALESCE(SUM(quantity_received), 0) AS received_quantity
     FROM purchase_order_items WHERE purchase_order_id = ?`,
    [order.id],
  );
  const status = Number(receiptTotals[0]?.outstanding_lines ?? 0) === 0
    ? "fully_received"
    : new Decimal(receiptTotals[0]?.received_quantity ?? "0").greaterThan(0)
      ? "partially_received"
      : order.status;
  await connection.execute("UPDATE purchase_orders SET status = ? WHERE id = ?", [status, order.id]);
  await connection.execute(
    "UPDATE purchase_requests SET status = ? WHERE id = ?",
    [status, requestId],
  );
  return { id: order.id, status };
}

export async function updatePurchaseRequest(
  id: number,
  input: z.infer<typeof updatePurchaseRequestSchema>,
  user: AuthUser,
) {
  const isAdmin = user.roles.includes("admin");
  return withTransaction(async (connection) => {
    const [requests] = await connection.execute<Array<RowDataPacket & {
      id: number; request_number: string; branch_id: number; supplier_id: number | null; requested_by: number; status: string;
      request_type: "purchase_request" | "manual_order"; subtotal: string; discount: string; tax: string; total: string;
    }>>(
      `SELECT id, request_number, branch_id, supplier_id, requested_by, status, request_type,
              subtotal, discount, tax, total
       FROM purchase_requests WHERE id = ? FOR UPDATE`,
      [id],
    );
    const request = requests[0];
    if (!request) throw new HttpError(404, "Purchase request not found.");
    const isOwnerDraft = request.requested_by === user.id && request.status === "draft";
    const isAdminEditable = isAdmin && ["draft", "pending_approval", "approved", "ordered", "partially_received"].includes(request.status);
    if (!isOwnerDraft && !isAdminEditable) throw new HttpError(403, "You cannot edit this purchase request.");

    if (input.supplierId !== null) await ensureActiveSupplier(connection, input.supplierId);
    const [oldItems] = await connection.execute<Array<RowDataPacket & {
      product_id: number | null; sku_snapshot: string; name_snapshot: string; requested_quantity: string;
      unit_cost: string; tax_rate: string; line_subtotal: string; discount_amount: string; tax_amount: string; line_total: string;
    }>>(
      `SELECT product_id, sku_snapshot, name_snapshot, requested_quantity, unit_cost, tax_rate,
              line_subtotal, discount_amount, tax_amount, line_total
       FROM purchase_request_items WHERE request_id = ? FOR UPDATE`,
      [id],
    );
    const existingProductIds = new Set(oldItems.flatMap((item) => item.product_id === null ? [] : [item.product_id]));
    const lines = await loadProductSnapshots(
      connection, input.items, existingProductIds, request.request_type !== "manual_order",
    );
    const order = isAdminEditable
      ? await syncApprovedPurchaseOrder(connection, id, input.supplierId, input.notes, lines)
      : null;
    const resultingStatus = order?.status ?? request.status;
    const before = {
      supplierId: request.supplier_id,
      status: request.status,
      totals: { subtotal: request.subtotal, discount: request.discount, tax: request.tax, total: request.total },
      items: oldItems.map((item) => ({
        productId: item.product_id,
        sku: item.sku_snapshot,
        name: item.name_snapshot,
        quantity: item.requested_quantity,
        unitCost: item.unit_cost,
        taxRate: item.tax_rate,
        subtotal: item.line_subtotal,
        discountAmount: item.discount_amount,
        tax: item.tax_amount,
        total: item.line_total,
      })),
    };
    const totals = await saveRequestItemsAndTotals(connection, id, lines);
    await connection.execute(
      `UPDATE purchase_requests
       SET supplier_id = ?, notes = ?, admin_comments = COALESCE(?, admin_comments)
       WHERE id = ?`,
      [input.supplierId, input.notes || null, isAdminEditable ? input.adminComment || null : null, id],
    );
    const after = {
      supplierId: input.supplierId,
      status: resultingStatus,
      totals,
      items: lines.map((line) => ({
        productId: line.productId, quantity: line.quantity, unitCost: line.unitCost,
        discountAmount: line.discountAmount, taxRate: line.taxRate,
      })),
    };
    await writePurchaseAudit(connection, user.id, "request.edited", id, order?.id ?? null, {
      requestNumber: request.request_number,
      before,
      after,
      adminComment: input.adminComment || null,
    });
    if (isAdminEditable) {
      await addUserNotification(
        connection, request.requested_by, id, "edited",
        `An administrator modified purchase request ${request.request_number}.`,
      );
    }
    return { id, requestNumber: request.request_number, status: resultingStatus, ...totals };
  });
}

export async function approvePurchaseRequest(
  id: number,
  input: z.infer<typeof approvePurchaseRequestSchema>,
  user: AuthUser,
) {
  requireAdmin(user);
  return withTransaction(async (connection) => {
    const [requests] = await connection.execute<Array<RowDataPacket & {
      id: number; request_number: string; request_type: string; branch_id: number; supplier_id: number | null;
      requested_by: number; status: string; notes: string | null;
    }>>(
      `SELECT id, request_number, request_type, branch_id, supplier_id, requested_by, status, notes
       FROM purchase_requests WHERE id = ? FOR UPDATE`,
      [id],
    );
    const request = requests[0];
    if (!request) throw new HttpError(404, "Purchase request not found.");
    if (request.status !== "pending_approval") throw new HttpError(409, "Only pending purchase requests can be approved.");
    if (request.requested_by === user.id) throw new HttpError(403, "You cannot approve an order you submitted.");
    const [items] = await connection.execute<Array<RowDataPacket & {
      product_id: number | null; requested_quantity: string; unit_cost: string;
    }>>(
      `SELECT product_id, requested_quantity, unit_cost
       FROM purchase_request_items WHERE request_id = ? ORDER BY id FOR UPDATE`,
      [id],
    );
    if (!items.length || items.some((item) => item.product_id === null)) {
      throw new HttpError(409, "The request contains a product that is no longer available.");
    }
    let orderId: number;
    let orderNumber: string;
    if (request.request_type === "manual_order") {
      const [orders] = await connection.execute<Array<RowDataPacket & {
        id: number; order_number: string; status: string;
      }>>(
        "SELECT id, order_number, status FROM purchase_orders WHERE purchase_request_id = ? FOR UPDATE",
        [id],
      );
      if (!orders[0] || orders[0].status !== "pending_approval") {
        throw new HttpError(409, "The manual order is no longer pending approval.");
      }
      orderId = orders[0].id;
      orderNumber = orders[0].order_number;
      await connection.execute("UPDATE purchase_orders SET status = 'approved' WHERE id = ?", [orderId]);
    } else {
      orderNumber = `PO-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${randomUUID().slice(0, 8).toUpperCase()}`;
      const [orderResult] = await connection.execute(
        `INSERT INTO purchase_orders
           (branch_id, supplier_id, order_number, status, notes, created_by, purchase_request_id)
         VALUES (?, ?, ?, 'ordered', ?, ?, ?)`,
        [request.branch_id, request.supplier_id, orderNumber,
          [request.request_number, request.notes].filter(Boolean).join(" — ").slice(0, 1000) || null,
          user.id, request.id],
      );
      orderId = (orderResult as ResultSetHeader).insertId;
      for (const item of items) {
        await connection.execute(
          `INSERT INTO purchase_order_items (purchase_order_id, product_id, quantity_ordered, unit_cost)
           VALUES (?, ?, ?, ?)`,
          [orderId, item.product_id, item.requested_quantity, item.unit_cost],
        );
      }
    }
    const requestStatus = request.request_type === "manual_order" ? "approved" : "ordered";
    await connection.execute(
      `UPDATE purchase_requests
       SET status = ?, reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(3), rejection_reason = NULL,
           admin_comments = COALESCE(?, admin_comments)
       WHERE id = ?`,
      [requestStatus, user.id, input.comments || null, id],
    );
    await connection.execute(
      `INSERT INTO purchase_approvals (request_id, purchase_order_id, approver_id, decision, comments)
       VALUES (?, ?, ?, 'approved', ?)`,
      [id, orderId, user.id, input.comments || null],
    );
    await addUserNotification(
      connection, request.requested_by, id, "approved",
      `Purchase request ${request.request_number} was approved.`,
    );
    await addUserNotification(
      connection, request.requested_by, id, "order_ready",
      `Purchase order ${orderNumber} is ready for receiving.`,
    );
    await writePurchaseAudit(connection, user.id, "request.approved", id, orderId, {
      requestNumber: request.request_number, orderNumber, comments: input.comments || null,
    });
    return { id, status: requestStatus, purchaseOrderId: orderId, orderNumber };
  });
}

export async function rejectPurchaseRequest(
  id: number,
  input: z.infer<typeof rejectPurchaseRequestSchema>,
  user: AuthUser,
) {
  requireAdmin(user);
  return withTransaction(async (connection) => {
    const [requests] = await connection.execute<Array<RowDataPacket & {
      id: number; request_number: string; requested_by: number; status: string; request_type: string;
    }>>(
      "SELECT id, request_number, requested_by, status, request_type FROM purchase_requests WHERE id = ? FOR UPDATE",
      [id],
    );
    const request = requests[0];
    if (!request) throw new HttpError(404, "Purchase request not found.");
    if (request.status !== "pending_approval") throw new HttpError(409, "Only pending purchase requests can be rejected.");
    if (request.requested_by === user.id) throw new HttpError(403, "You cannot reject an order you submitted.");
    await connection.execute(
      `UPDATE purchase_requests
       SET status = 'rejected', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(3), rejection_reason = ?
       WHERE id = ?`,
      [user.id, input.reason, id],
    );
    await connection.execute(
      `INSERT INTO purchase_approvals (request_id, approver_id, decision, comments)
       VALUES (?, ?, 'rejected', ?)`,
      [id, user.id, input.reason],
    );
    let orderId: number | null = null;
    if (request.request_type === "manual_order") {
      const [orders] = await connection.execute<Array<RowDataPacket & { id: number }>>(
        "SELECT id FROM purchase_orders WHERE purchase_request_id = ? AND status = 'pending_approval' FOR UPDATE",
        [id],
      );
      if (orders[0]) {
        orderId = orders[0].id;
        await connection.execute("UPDATE purchase_orders SET status = 'rejected' WHERE id = ?", [orderId]);
      }
    }
    await addUserNotification(
      connection, request.requested_by, id, "rejected",
      `Purchase request ${request.request_number} was rejected: ${input.reason}`,
    );
    await writePurchaseAudit(connection, user.id, "request.rejected", id, orderId, {
      requestNumber: request.request_number, reason: input.reason,
    });
    return { id, status: "rejected", reason: input.reason, purchaseOrderId: orderId };
  });
}

export async function cancelPurchaseRequest(id: number, user: AuthUser) {
  return withTransaction(async (connection) => {
    const [requests] = await connection.execute<Array<RowDataPacket & {
      id: number; request_number: string; requested_by: number; branch_id: number; status: string;
    }>>(
      "SELECT id, request_number, requested_by, branch_id, status FROM purchase_requests WHERE id = ? FOR UPDATE",
      [id],
    );
    const request = requests[0];
    if (!request) throw new HttpError(404, "Purchase request not found.");
    const isAdmin = user.roles.includes("admin");
    if (!isAdmin && (request.requested_by !== user.id || request.branch_id !== user.branchId)) {
      throw new HttpError(404, "Purchase request not found.");
    }
    if (!["draft", "pending_approval", "approved", "ordered"].includes(request.status)) {
      throw new HttpError(409, "This purchase request can no longer be cancelled.");
    }
    const [orders] = await connection.execute<Array<RowDataPacket & { id: number; status: string }>>(
      "SELECT id, status FROM purchase_orders WHERE purchase_request_id = ? FOR UPDATE",
      [id],
    );
    let orderId: number | null = null;
    if (orders[0]) {
      const [received] = await connection.execute<Array<RowDataPacket & { count: number }>>(
        "SELECT COUNT(*) AS count FROM purchase_order_items WHERE purchase_order_id = ? AND quantity_received > 0",
        [orders[0].id],
      );
      if (Number(received[0]?.count ?? 0)) throw new HttpError(409, "An order with received goods cannot be cancelled.");
      if (!isAdmin && (orders[0].status !== "pending_approval" || request.requested_by !== user.id)) {
        throw new HttpError(403, "Only an administrator can cancel an approved purchase order.");
      }
      await connection.execute("UPDATE purchase_orders SET status = 'cancelled' WHERE id = ?", [orders[0].id]);
      orderId = orders[0].id;
    }
    await connection.execute("UPDATE purchase_requests SET status = 'cancelled' WHERE id = ?", [id]);
    await writePurchaseAudit(connection, user.id, "request.cancelled", id, orderId, {
      requestNumber: request.request_number,
    });
    return { id, status: "cancelled" };
  });
}

function requestConditions(user: AuthUser) {
  if (user.roles.includes("admin")) {
    return {
      sql: "NOT (pr.request_type = 'manual_order' AND pr.status = 'draft')",
      params: [] as number[],
    };
  }
  return { sql: "pr.requested_by = ? AND pr.branch_id = ?", params: [user.id, user.branchId] };
}

export async function listPurchaseRequests(user: AuthUser) {
  const conditions = requestConditions(user);
  const [rows] = await pool.execute<Array<RequestRecord>>(
    `SELECT pr.id, pr.request_number, pr.branch_id, pr.supplier_id, s.name AS supplier_name,
            pr.requested_by, u.name AS requester_name, pr.request_type, pr.status, pr.notes,
            pr.subtotal, pr.discount, pr.tax, pr.total,
            pr.submitted_at, pr.created_at, reviewer.name AS reviewed_by_name, pr.reviewed_at, pr.rejection_reason,
            COALESCE(pr.admin_comments, pa.comments) AS approval_comments, po.order_number,
            COUNT(DISTINCT pri.id) AS item_count, COALESCE(SUM(pri.requested_quantity), 0) AS requested_quantity
     FROM purchase_requests pr
     LEFT JOIN suppliers s ON s.id = pr.supplier_id
     JOIN users u ON u.id = pr.requested_by
     LEFT JOIN users reviewer ON reviewer.id = pr.reviewed_by
     LEFT JOIN purchase_approvals pa ON pa.request_id = pr.id
     LEFT JOIN purchase_orders po ON po.purchase_request_id = pr.id
     LEFT JOIN purchase_request_items pri ON pri.request_id = pr.id
     WHERE ${conditions.sql}
     GROUP BY pr.id, s.name, u.name, reviewer.name, pa.comments, po.order_number
     ORDER BY pr.created_at DESC LIMIT 300`,
    conditions.params,
  );
  return rows.map((row) => ({
    id: row.id,
    requestNumber: row.request_number,
    branchId: row.branch_id,
    supplierId: row.supplier_id,
    supplier: row.supplier_name,
    requestedBy: row.requested_by,
    requester: row.requester_name,
    status: row.status,
    requestType: row.request_type,
    notes: row.notes,
    subtotal: row.subtotal,
    discount: row.discount,
    tax: row.tax,
    total: row.total,
    itemCount: Number(row.item_count),
    requestedQuantity: row.requested_quantity,
    submittedAt: row.submitted_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    reviewedBy: row.reviewed_by_name,
    reviewedAt: row.reviewed_at?.toISOString() ?? null,
    rejectionReason: row.rejection_reason,
    adminComments: row.approval_comments,
    purchaseOrderNumber: row.order_number,
  }));
}

export async function getPurchaseRequest(id: number, user: AuthUser) {
  const conditions = user.roles.includes("admin")
    ? "pr.id = ? AND (pr.request_type <> 'manual_order' OR pr.status <> 'draft' OR pr.requested_by = ?)"
    : "pr.id = ? AND pr.requested_by = ? AND pr.branch_id = ?";
  const values = user.roles.includes("admin") ? [id, user.id] : [id, user.id, user.branchId];
  const [requests] = await pool.execute<Array<RequestRecord>>(
    `SELECT pr.id, pr.request_number, pr.branch_id, pr.supplier_id, s.name AS supplier_name,
            pr.requested_by, u.name AS requester_name, pr.request_type, pr.status, pr.notes,
            pr.subtotal, pr.discount, pr.tax, pr.total,
            pr.submitted_at, pr.created_at, reviewer.name AS reviewed_by_name, pr.reviewed_at, pr.rejection_reason,
            COALESCE(pr.admin_comments, pa.comments) AS approval_comments, po.order_number,
            0 AS item_count, '0' AS requested_quantity
     FROM purchase_requests pr
     LEFT JOIN suppliers s ON s.id = pr.supplier_id
     JOIN users u ON u.id = pr.requested_by
     LEFT JOIN users reviewer ON reviewer.id = pr.reviewed_by
     LEFT JOIN purchase_approvals pa ON pa.request_id = pr.id
     LEFT JOIN purchase_orders po ON po.purchase_request_id = pr.id
     WHERE ${conditions} LIMIT 1`,
    values,
  );
  const request = requests[0];
  if (!request) throw new HttpError(404, "Purchase request not found.");
  const [items] = await pool.execute<Array<RowDataPacket & {
    id: number; product_id: number | null; sku_snapshot: string; name_snapshot: string; unit_snapshot: string;
    requested_quantity: string; unit_cost: string; tax_rate: string; line_subtotal: string;
    discount_amount: string; tax_amount: string; line_total: string;
  }>>(
    `SELECT id, product_id, sku_snapshot, name_snapshot, unit_snapshot, requested_quantity, unit_cost,
            tax_rate, line_subtotal, discount_amount, tax_amount, line_total
     FROM purchase_request_items WHERE request_id = ? ORDER BY id`,
    [id],
  );
  const requestedQuantity = items.reduce(
    (sum, item) => sum.plus(item.requested_quantity),
    new Decimal(0),
  ).toFixed(3);
  return {
    request: {
      id: request.id,
      requestNumber: request.request_number,
      branchId: request.branch_id,
      supplierId: request.supplier_id,
      supplier: request.supplier_name,
      requestedBy: request.requested_by,
      requester: request.requester_name,
      status: request.status,
      requestType: request.request_type,
      notes: request.notes,
      subtotal: request.subtotal,
      discount: request.discount,
      tax: request.tax,
      total: request.total,
      submittedAt: request.submitted_at?.toISOString() ?? null,
      createdAt: request.created_at.toISOString(),
      reviewedBy: request.reviewed_by_name,
      reviewedAt: request.reviewed_at?.toISOString() ?? null,
      rejectionReason: request.rejection_reason,
      adminComments: request.approval_comments,
      purchaseOrderNumber: request.order_number,
      itemCount: items.length,
      requestedQuantity,
    },
    items: items.map((item) => ({
      id: item.id,
      productId: item.product_id,
      sku: item.sku_snapshot,
      name: item.name_snapshot,
      unit: item.unit_snapshot,
      quantity: item.requested_quantity,
      unitCost: item.unit_cost,
      taxRate: item.tax_rate,
      subtotal: item.line_subtotal,
      discountAmount: item.discount_amount,
      taxAmount: item.tax_amount,
      total: item.line_total,
    })),
  };
}

export async function listPurchaseRequestNotifications(user: AuthUser) {
  const [rows] = await pool.execute<Array<RowDataPacket & {
    id: number; request_id: number; request_number: string; event_type: string; message: string;
    read_at: Date | null; created_at: Date;
  }>>(
    `SELECT n.id, n.request_id, r.request_number, n.event_type, n.message, n.read_at, n.created_at
     FROM purchase_request_notifications n
     JOIN purchase_requests r ON r.id = n.request_id
     WHERE n.recipient_user_id = ? ORDER BY n.created_at DESC LIMIT 100`,
    [user.id],
  );
  return rows.map((row) => ({
    id: row.id,
    requestId: row.request_id,
    requestNumber: row.request_number,
    eventType: row.event_type,
    message: row.message,
    readAt: row.read_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
  }));
}

export async function markPurchaseRequestNotificationRead(id: number, user: AuthUser) {
  const [result] = await pool.execute(
    "UPDATE purchase_request_notifications SET read_at = UTC_TIMESTAMP(3) WHERE id = ? AND recipient_user_id = ? AND read_at IS NULL",
    [id, user.id],
  );
  if ((result as ResultSetHeader).affectedRows === 0) {
    const [rows] = await pool.execute<Array<RowDataPacket & { id: number }>>(
      "SELECT id FROM purchase_request_notifications WHERE id = ? AND recipient_user_id = ?",
      [id, user.id],
    );
    if (!rows[0]) throw new HttpError(404, "Purchase notification not found.");
  }
  return { id, read: true };
}
