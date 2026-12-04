import { Decimal } from "decimal.js";
import type { RowDataPacket } from "mysql2";
import { z } from "zod";
import type { AuthUser } from "./auth.js";
import { query } from "./db.js";
import { HttpError } from "./errors.js";
import { calculateReportProfit, parseReportRange } from "./reports.js";

const comparisonTypes = ["sales", "profit", "expenses", "products", "stock", "branches", "cashiers"] as const;
const comparisonQuerySchema = z.object({
  type: z.enum(comparisonTypes),
  from: z.iso.date(),
  to: z.iso.date(),
  previousFrom: z.iso.date(),
  previousTo: z.iso.date(),
  branchId: z.coerce.number().int().positive().optional(),
  categoryId: z.coerce.number().int().positive().optional(),
  cashierId: z.coerce.number().int().positive().optional(),
}).strict();

export type ComparisonFilters = z.infer<typeof comparisonQuerySchema>;

type ReportRange = { from: string; to: string };
type BranchScope = { ids: number[] | null; sql: string; values: number[] };
type ComparisonValue = { label: string; value: string | null; kind?: "currency" | "quantity" | "number" };
type ComparisonPeriod = {
  summary: Record<string, string | null>;
  rows: ComparisonValue[];
  notes?: string[];
};

function isAdmin(user: AuthUser): boolean {
  return user.roles.includes("admin");
}

function branchCondition(alias: string, branchIds: number[] | null) {
  if (branchIds === null) return { sql: "", values: [] as number[] };
  if (!branchIds.length) return { sql: "AND 1=0", values: [] as number[] };
  return { sql: `AND ${alias}.branch_id IN (${branchIds.map(() => "?").join(",")})`, values: branchIds };
}

async function getBranchScope(user: AuthUser, selectedBranchId?: number): Promise<BranchScope> {
  if (isAdmin(user)) {
    const ids = selectedBranchId === undefined ? null : [selectedBranchId];
    return { ids, ...branchCondition("s", ids) };
  }
  const assignments = await query<Array<RowDataPacket & { branch_id: number }>>(
    `SELECT branch_id FROM branch_assignments WHERE user_id=?
     UNION SELECT ? AS branch_id`,
    [user.id, user.branchId],
  );
  const accessibleIds = [...new Set(assignments.map((row) => Number(row.branch_id)))];
  if (selectedBranchId !== undefined && !accessibleIds.includes(selectedBranchId)) {
    throw new HttpError(403, "You do not have access to compare this branch.");
  }
  const ids = selectedBranchId === undefined ? accessibleIds : [selectedBranchId];
  return { ids, ...branchCondition("s", ids) };
}

function scopedCondition(alias: string, branchIds: number[] | null) {
  return branchCondition(alias, branchIds);
}

function dateCondition(alias: string) {
  return `${alias}.created_at>=? AND ${alias}.created_at<DATE_ADD(?, INTERVAL 1 DAY)`;
}

function toDecimal(value: string | number | null | undefined): Decimal {
  return new Decimal(value ?? 0);
}

function toMoney(value: Decimal | string | number | null | undefined): string {
  return new Decimal(value ?? 0).toFixed(2);
}

function toQuantity(value: Decimal | string | number | null | undefined): string {
  return new Decimal(value ?? 0).toFixed(3);
}

function filterForSales(alias: string, filters: ComparisonFilters, includeCategory: boolean) {
  const conditions: string[] = [];
  const values: number[] = [];
  if (filters.cashierId !== undefined) {
    conditions.push(`AND ${alias}.cashier_id=?`);
    values.push(filters.cashierId);
  }
  if (includeCategory && filters.categoryId !== undefined) {
    conditions.push("AND p.category_id=?");
    values.push(filters.categoryId);
  }
  return { sql: conditions.join(" "), values };
}

async function loadSalesPeriod(range: ReportRange, scope: BranchScope, filters: ComparisonFilters): Promise<ComparisonPeriod> {
  const categoryJoin = filters.categoryId === undefined ? "" : "JOIN sale_items si ON si.sale_id=s.id JOIN products p ON p.id=si.product_id";
  const revenueExpression = filters.categoryId === undefined
    ? "COALESCE(SUM(GREATEST(s.subtotal-s.discount,0)),0)"
    : "COALESCE(SUM(si.net_total),0)";
  const salesFilter = filterForSales("s", filters, true);
  const salesRows = await query<Array<RowDataPacket & { revenue: string; transactions: number }>>(
    `SELECT ${revenueExpression} AS revenue, COUNT(DISTINCT s.id) AS transactions
     FROM sales s ${categoryJoin}
     WHERE s.status='completed' AND ${dateCondition("s")} ${scopedCondition("s", scope.ids).sql}
       ${salesFilter.sql}`,
    [range.from, range.to, ...scope.values, ...salesFilter.values],
  );
  const refundCategoryJoin = filters.categoryId === undefined
    ? ""
    : "JOIN sale_items si ON si.id=ri.sale_item_id JOIN products p ON p.id=si.product_id";
  const refundFilter = filterForSales("s", filters, true);
  const refundRows = await query<Array<RowDataPacket & { refunds: string }>>(
    `SELECT COALESCE(SUM(ri.net_amount),0) AS refunds
     FROM refunds r JOIN sales s ON s.id=r.sale_id JOIN refund_items ri ON ri.refund_id=r.id ${refundCategoryJoin}
     WHERE r.status='completed' AND ${dateCondition("r")} ${scopedCondition("r", scope.ids).sql}
       ${refundFilter.sql}`,
    [range.from, range.to, ...scopedCondition("r", scope.ids).values, ...refundFilter.values],
  );
  const revenue = toDecimal(salesRows[0]?.revenue);
  const refunds = toDecimal(refundRows[0]?.refunds);
  const transactions = Number(salesRows[0]?.transactions ?? 0);
  return {
    summary: {
      revenue: toMoney(revenue),
      refunds: toMoney(refunds),
      netRevenue: toMoney(revenue.minus(refunds)),
      transactions: String(transactions),
    },
    rows: [
      { label: "Sales revenue", value: toMoney(revenue), kind: "currency" },
      { label: "Refunds", value: toMoney(refunds), kind: "currency" },
      { label: "Net revenue", value: toMoney(revenue.minus(refunds)), kind: "currency" },
    ],
  };
}

async function loadProfitPeriod(range: ReportRange, scope: BranchScope, filters: ComparisonFilters): Promise<ComparisonPeriod> {
  const salesFilter = filterForSales("s", filters, true);
  const salesRows = await query<Array<RowDataPacket & {
    revenue: string; cogs: string; sold_units: string; costed_units: string; transactions: number;
  }>>(
    `SELECT COALESCE(SUM(CASE WHEN ?=1 THEN line_revenue ELSE full_revenue END),0) AS revenue,
            COALESCE(SUM(cogs),0) AS cogs, COALESCE(SUM(sold_units),0) AS sold_units,
            COALESCE(SUM(costed_units),0) AS costed_units, COUNT(*) AS transactions
     FROM (
       SELECT s.id, GREATEST(s.subtotal-s.discount,0) AS full_revenue,
              SUM(si.net_total) AS line_revenue,
              SUM(si.unit_cost_snapshot*si.quantity) AS cogs,
              SUM(si.quantity) AS sold_units,
              SUM(CASE WHEN si.unit_cost_snapshot IS NOT NULL THEN si.quantity ELSE 0 END) AS costed_units
       FROM sales s JOIN sale_items si ON si.sale_id=s.id JOIN products p ON p.id=si.product_id
       WHERE s.status='completed' AND ${dateCondition("s")} ${scopedCondition("s", scope.ids).sql}
         ${salesFilter.sql}
       GROUP BY s.id, s.subtotal, s.discount
     ) period_sales`,
    [filters.categoryId === undefined ? 0 : 1, range.from, range.to, ...scope.values, ...salesFilter.values],
  );
  const refundFilter = filterForSales("s", filters, true);
  const refundScope = scopedCondition("r", scope.ids);
  const refundRows = await query<Array<RowDataPacket & {
    refunded_net: string; return_cogs: string; unknown_refund_units: string;
  }>>(
    `SELECT COALESCE(SUM(ri.net_amount),0) AS refunded_net,
            COALESCE(SUM(si.unit_cost_snapshot*ri.quantity),0) AS return_cogs,
            COALESCE(SUM(CASE WHEN si.unit_cost_snapshot IS NULL THEN ri.quantity ELSE 0 END),0) AS unknown_refund_units
     FROM refunds r JOIN sales s ON s.id=r.sale_id JOIN refund_items ri ON ri.refund_id=r.id
     JOIN sale_items si ON si.id=ri.sale_item_id JOIN products p ON p.id=si.product_id
     WHERE r.status='completed' AND ${dateCondition("r")} ${refundScope.sql} ${refundFilter.sql}`,
    [range.from, range.to, ...refundScope.values, ...refundFilter.values],
  );
  const expenseScope = scopedCondition("e", scope.ids);
  const expenseCashierFilter = filters.cashierId === undefined ? { sql: "", values: [] as number[] }
    : { sql: "AND e.created_by=?", values: [filters.cashierId] };
  const expenseRows = await query<Array<RowDataPacket & { expenses: string }>>(
    `SELECT COALESCE(SUM(e.amount),0) AS expenses FROM expenses e
     WHERE e.status='approved' AND ${dateCondition("e")} ${expenseScope.sql} ${expenseCashierFilter.sql}`,
    [range.from, range.to, ...expenseScope.values, ...expenseCashierFilter.values],
  );
  const sale = salesRows[0];
  const refund = refundRows[0];
  const profit = calculateReportProfit({
    revenue: String(sale?.revenue ?? "0"),
    refundedNet: String(refund?.refunded_net ?? "0"),
    costOfGoodsSold: String(sale?.cogs ?? "0"),
    returnedCost: String(refund?.return_cogs ?? "0"),
    expenses: String(expenseRows[0]?.expenses ?? "0"),
    soldUnits: String(sale?.sold_units ?? "0"),
    costedUnits: String(sale?.costed_units ?? "0"),
    unknownRefundUnits: String(refund?.unknown_refund_units ?? "0"),
  });
  const netProfit = filters.categoryId === undefined ? profit.netProfit : null;
  const summary = {
    grossProfit: profit.grossProfit,
    netProfit,
    costCoverage: String(profit.costCoverage),
    expenses: toMoney(expenseRows[0]?.expenses),
    transactions: String(sale?.transactions ?? 0),
  };
  return {
    summary,
    ...(filters.categoryId === undefined ? {} : {
      notes: ["Expenses are not allocated by product category; net profit is unavailable when a category filter is applied."],
    }),
    rows: [
      { label: "Gross profit", value: profit.grossProfit, kind: "currency" },
      { label: "Net profit", value: netProfit, kind: "currency" },
    ],
  };
}

async function loadExpensePeriod(range: ReportRange, scope: BranchScope, filters: ComparisonFilters): Promise<ComparisonPeriod> {
  const expenseScope = scopedCondition("e", scope.ids);
  const cashierFilter = filters.cashierId === undefined ? { sql: "", values: [] as number[] }
    : { sql: "AND e.created_by=?", values: [filters.cashierId] };
  const rows = await query<Array<RowDataPacket & { category: string; amount: string; count: number }>>(
    `SELECT ec.name AS category, COALESCE(SUM(e.amount),0) AS amount, COUNT(*) AS count
     FROM expenses e JOIN expense_categories ec ON ec.id=e.category_id
     WHERE e.status='approved' AND ${dateCondition("e")} ${expenseScope.sql} ${cashierFilter.sql}
     GROUP BY ec.id, ec.name ORDER BY amount DESC`,
    [range.from, range.to, ...expenseScope.values, ...cashierFilter.values],
  );
  const total = rows.reduce((sum, row) => sum.plus(row.amount), new Decimal(0));
  const count = rows.reduce((sum, row) => sum + Number(row.count), 0);
  return {
    summary: { expenses: toMoney(total), count: String(count) },
    rows: rows.map((row) => ({ label: row.category, value: toMoney(row.amount), kind: "currency" })),
  };
}

async function loadProductPeriod(range: ReportRange, scope: BranchScope, filters: ComparisonFilters): Promise<ComparisonPeriod> {
  const categoryFilter = filters.categoryId === undefined ? { sql: "", values: [] as number[] }
    : { sql: "AND p.category_id=?", values: [filters.categoryId] };
  const cashierFilter = filters.cashierId === undefined ? { sql: "", values: [] as number[] }
    : { sql: "AND s.cashier_id=?", values: [filters.cashierId] };
  const joins = "FROM sales s JOIN sale_items si ON si.sale_id=s.id JOIN products p ON p.id=si.product_id";
  const where = `WHERE s.status='completed' AND ${dateCondition("s")} ${scopedCondition("s", scope.ids).sql}
    ${categoryFilter.sql} ${cashierFilter.sql}`;
  const values = (rangeValues: string[]) => [...rangeValues, ...scope.values, ...categoryFilter.values, ...cashierFilter.values];
  const totals = await query<Array<RowDataPacket & { revenue: string; units: string; transactions: number }>>(
    `SELECT COALESCE(SUM(si.net_total),0) AS revenue, COALESCE(SUM(si.quantity),0) AS units,
            COUNT(DISTINCT s.id) AS transactions ${joins} ${where}`,
    values([range.from, range.to]),
  );
  const rows = await query<Array<RowDataPacket & {
    name: string; sku: string; category: string | null; revenue: string; units: string;
  }>>(
    `SELECT p.name, p.sku, c.name AS category, COALESCE(SUM(si.net_total),0) AS revenue,
            COALESCE(SUM(si.quantity),0) AS units ${joins}
     LEFT JOIN categories c ON c.id=p.category_id ${where}
     GROUP BY p.id, p.name, p.sku, c.name ORDER BY revenue DESC LIMIT 50`,
    values([range.from, range.to]),
  );
  return {
    summary: {
      revenue: toMoney(totals[0]?.revenue),
      units: toQuantity(totals[0]?.units),
      transactions: String(totals[0]?.transactions ?? 0),
    },
    rows: rows.map((row) => ({
      label: `${row.name} · ${row.sku}`,
      value: toMoney(row.revenue),
      kind: "currency",
    })),
  };
}

async function loadStockPeriod(range: ReportRange, scope: BranchScope, filters: ComparisonFilters): Promise<ComparisonPeriod> {
  const movementScope = scopedCondition("sm", scope.ids);
  const categoryJoin = filters.categoryId === undefined ? "" : "JOIN products p ON p.id=sm.product_id";
  const categoryFilter = filters.categoryId === undefined ? { sql: "", values: [] as number[] }
    : { sql: "AND p.category_id=?", values: [filters.categoryId] };
  const cashierFilter = filters.cashierId === undefined ? { sql: "", values: [] as number[] }
    : { sql: "AND sm.created_by=?", values: [filters.cashierId] };
  const rows = await query<Array<RowDataPacket & {
    movement_type: string; net: string; volume: string; inbound: string; outbound: string; count: number;
  }>>(
    `SELECT sm.movement_type, COALESCE(SUM(sm.quantity),0) AS net,
            COALESCE(SUM(ABS(sm.quantity)),0) AS volume,
            COALESCE(SUM(CASE WHEN sm.quantity>0 THEN sm.quantity ELSE 0 END),0) AS inbound,
            COALESCE(SUM(CASE WHEN sm.quantity<0 THEN -sm.quantity ELSE 0 END),0) AS outbound,
            COUNT(*) AS count
     FROM stock_movements sm ${categoryJoin}
     WHERE ${dateCondition("sm")} ${movementScope.sql} ${categoryFilter.sql} ${cashierFilter.sql}
     GROUP BY sm.movement_type ORDER BY volume DESC`,
    [range.from, range.to, ...movementScope.values, ...categoryFilter.values, ...cashierFilter.values],
  );
  const sumField = (field: "net" | "volume" | "inbound" | "outbound") =>
    rows.reduce((total, row) => total.plus(row[field]), new Decimal(0));
  const count = rows.reduce((total, row) => total + Number(row.count), 0);
  return {
    summary: {
      netMovement: toQuantity(sumField("net")),
      movementVolume: toQuantity(sumField("volume")),
      inbound: toQuantity(sumField("inbound")),
      outbound: toQuantity(sumField("outbound")),
      count: String(count),
    },
    rows: rows.map((row) => ({ label: row.movement_type.replaceAll("_", " "), value: toQuantity(row.net), kind: "quantity" })),
  };
}

async function loadBranchPeriod(range: ReportRange, scope: BranchScope, filters: ComparisonFilters): Promise<ComparisonPeriod> {
  const salesFilter = filterForSales("s", filters, true);
  const categoryJoin = filters.categoryId === undefined ? "" : "JOIN sale_items si ON si.sale_id=s.id JOIN products p ON p.id=si.product_id";
  const revenueExpression = filters.categoryId === undefined
    ? "COALESCE(SUM(GREATEST(s.subtotal-s.discount,0)),0)"
    : "COALESCE(SUM(si.net_total),0)";
  const branchIds = scope.ids;
  const branchConditionSql = branchIds === null ? "" : branchIds.length
    ? `AND s.branch_id IN (${branchIds.map(() => "?").join(",")})`
    : "AND 1=0";
  const sales = await query<Array<RowDataPacket & { id: number; name: string; revenue: string; transactions: number }>>(
    `SELECT b.id, b.name, ${revenueExpression} AS revenue, COUNT(DISTINCT s.id) AS transactions
     FROM sales s JOIN branches b ON b.id=s.branch_id ${categoryJoin}
     WHERE s.status='completed' AND ${dateCondition("s")} ${branchConditionSql} ${salesFilter.sql}
     GROUP BY b.id, b.name ORDER BY revenue DESC`,
    [range.from, range.to, ...(branchIds ?? []), ...salesFilter.values],
  );
  const expenseConditionSql = branchIds === null ? "" : branchIds.length
    ? `AND e.branch_id IN (${branchIds.map(() => "?").join(",")})`
    : "AND 1=0";
  const expenses = await query<Array<RowDataPacket & { id: number; name: string; amount: string }>>(
    `SELECT b.id, b.name, COALESCE(SUM(e.amount),0) AS amount
     FROM expenses e JOIN branches b ON b.id=e.branch_id
     WHERE e.status='approved' AND ${dateCondition("e")} ${expenseConditionSql}
     GROUP BY b.id, b.name`,
    [range.from, range.to, ...(branchIds ?? [])],
  );
  const byBranch = new Map<number, { name: string; revenue: Decimal; expenses: Decimal; transactions: number }>();
  for (const row of sales) byBranch.set(Number(row.id), {
    name: row.name, revenue: toDecimal(row.revenue), expenses: new Decimal(0), transactions: Number(row.transactions),
  });
  for (const row of expenses) {
    const existing = byBranch.get(Number(row.id)) ?? {
      name: row.name, revenue: new Decimal(0), expenses: new Decimal(0), transactions: 0,
    };
    existing.expenses = toDecimal(row.amount);
    byBranch.set(Number(row.id), existing);
  }
  const branchRows = [...byBranch.entries()].map(([id, row]) => ({ id, ...row }));
  const revenue = branchRows.reduce((total, row) => total.plus(row.revenue), new Decimal(0));
  const expenseTotal = branchRows.reduce((total, row) => total.plus(row.expenses), new Decimal(0));
  const transactions = branchRows.reduce((total, row) => total + row.transactions, 0);
  return {
    summary: { revenue: toMoney(revenue), expenses: toMoney(expenseTotal), transactions: String(transactions) },
    rows: branchRows.sort((a, b) => b.revenue.comparedTo(a.revenue)).map((row) => ({
      label: row.name, value: toMoney(row.revenue), kind: "currency",
    })),
  };
}

async function loadCashierPeriod(range: ReportRange, scope: BranchScope, filters: ComparisonFilters): Promise<ComparisonPeriod> {
  const salesFilter = filterForSales("s", filters, true);
  const categoryJoin = filters.categoryId === undefined ? "" : "JOIN sale_items si ON si.sale_id=s.id JOIN products p ON p.id=si.product_id";
  const revenueExpression = filters.categoryId === undefined
    ? "COALESCE(SUM(GREATEST(s.subtotal-s.discount,0)),0)"
    : "COALESCE(SUM(si.net_total),0)";
  const rows = await query<Array<RowDataPacket & { id: number; name: string; revenue: string; transactions: number }>>(
    `SELECT u.id, u.name, ${revenueExpression} AS revenue, COUNT(DISTINCT s.id) AS transactions
     FROM sales s JOIN users u ON u.id=s.cashier_id ${categoryJoin}
     WHERE s.status='completed' AND ${dateCondition("s")} ${scopedCondition("s", scope.ids).sql} ${salesFilter.sql}
     GROUP BY u.id, u.name ORDER BY revenue DESC`,
    [range.from, range.to, ...scope.values, ...salesFilter.values],
  );
  const revenue = rows.reduce((total, row) => total.plus(row.revenue), new Decimal(0));
  const transactions = rows.reduce((total, row) => total + Number(row.transactions), 0);
  return {
    summary: { revenue: toMoney(revenue), transactions: String(transactions) },
    rows: rows.map((row) => ({ label: row.name, value: toMoney(row.revenue), kind: "currency" })),
  };
}

async function loadComparisonPeriod(
  type: ComparisonFilters["type"], range: ReportRange, scope: BranchScope, filters: ComparisonFilters,
): Promise<ComparisonPeriod> {
  switch (type) {
    case "sales": return loadSalesPeriod(range, scope, filters);
    case "profit": return loadProfitPeriod(range, scope, filters);
    case "expenses": return loadExpensePeriod(range, scope, filters);
    case "products": return loadProductPeriod(range, scope, filters);
    case "stock": return loadStockPeriod(range, scope, filters);
    case "branches": return loadBranchPeriod(range, scope, filters);
    case "cashiers": return loadCashierPeriod(range, scope, filters);
  }
}

export function parseComparisonFilters(input: Record<string, unknown>): ComparisonFilters {
  const parsed = comparisonQuerySchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Provide valid comparison types, dates, and filters.");
  parseReportRange({ from: parsed.data.from, to: parsed.data.to });
  parseReportRange({ from: parsed.data.previousFrom, to: parsed.data.previousTo });
  return parsed.data;
}

export async function getReportComparison(user: AuthUser, filters: ComparisonFilters) {
  const scope = await getBranchScope(user, filters.branchId);
  const currentRange = { from: filters.from, to: filters.to };
  const previousRange = { from: filters.previousFrom, to: filters.previousTo };
  const [current, previous] = await Promise.all([
    loadComparisonPeriod(filters.type, currentRange, scope, filters),
    loadComparisonPeriod(filters.type, previousRange, scope, filters),
  ]);
  return { type: filters.type, currentRange, previousRange, current, previous };
}

export async function getReportComparisonOptions(user: AuthUser) {
  const scope = await getBranchScope(user);
  const branchIds = scope.ids;
  const branchConditionSql = branchIds === null ? "" : branchIds.length
    ? `WHERE id IN (${branchIds.map(() => "?").join(",")})`
    : "WHERE 1=0";
  const cashierBranchCondition = branchIds === null ? "" : branchIds.length
    ? `AND (u.branch_id IN (${branchIds.map(() => "?").join(",")})
       OR EXISTS (SELECT 1 FROM branch_assignments ba WHERE ba.user_id=u.id AND ba.branch_id IN (${branchIds.map(() => "?").join(",")})))`
    : "AND 1=0";
  const [branches, categories, cashiers] = await Promise.all([
    query<Array<RowDataPacket & { id: number; name: string; code: string }>>(
      `SELECT id, name, code FROM branches ${branchConditionSql} ORDER BY name`,
      branchIds ?? [],
    ),
    query<Array<RowDataPacket & { id: number; name: string }>>(
      "SELECT id, name FROM categories ORDER BY name",
    ),
    query<Array<RowDataPacket & { id: number; name: string }>>(
      `SELECT DISTINCT u.id, u.name FROM users u
       JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id
       WHERE u.is_active=TRUE AND r.name='cashier' ${cashierBranchCondition}
       ORDER BY u.name`,
      branchIds === null ? [] : [...branchIds, ...branchIds],
    ),
  ]);
  return {
    branches: branches.map((branch) => ({ id: Number(branch.id), name: branch.name, code: branch.code })),
    categories: categories.map((category) => ({ id: Number(category.id), name: category.name })),
    cashiers: cashiers.map((cashier) => ({ id: Number(cashier.id), name: cashier.name })),
  };
}
