import { useQuery } from "@tanstack/react-query";
import { CalendarDays, CircleDollarSign, ShoppingBasket, TrendingUp, ReceiptText, RotateCcw, Download } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { api, getErrorMessage, type BranchReport, type User } from "../../api";
import { EmptyState, ErrorBanner, LoadingRows, MetricCard, PageHeader, dateInputValue, money } from "../../shared";

const ReportsCharts = lazy(() => import("../../ReportsCharts"));

const ReportComparisonChart = lazy(() => import("../../ReportComparisonChart"));

type ReportComparisonPeriod = {
  summary: Record<string, string | null>;
  rows: Array<{ label: string; value: string | null; kind?: "currency" | "quantity" | "number" }>;
  notes?: string[];
};

type ReportComparisonResponse = {
  type: string;
  currentRange: { from: string; to: string };
  previousRange: { from: string; to: string };
  current: ReportComparisonPeriod;
  previous: ReportComparisonPeriod;
};

export function ReportsPage({ user }: { user: User }) {
  const today = new Date();
  const thirtyDaysAgo = new Date(today);
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 29);
  const [from, setFrom] = useState(dateInputValue(thirtyDaysAgo));
  const [to, setTo] = useState(dateInputValue(today));
  const canView = user.roles.some((role) => ["admin", "manager", "accountant"].includes(role));
  const validRange = Boolean(from && to && from <= to);
  const report = useQuery({
    queryKey: ["reports", from, to],
    enabled: canView && validRange,
    queryFn: async () => (await api.get<BranchReport>("/reports/summary", { params: { from, to } })).data,
  });
  const data = report.data;
  const downloadCsv = () => {
    if (!data) return;
    const rows: Array<Array<string | number>> = [
      ["Section", "Metric", "Value"],
      ["Summary", "Sales revenue (excl. tax)", data.summary.revenue],
      ["Summary", "Tax collected", data.summary.tax],
      ["Summary", "Transactions", data.summary.transactions],
      ["Summary", "Average order", data.summary.averageOrder],
      ["Summary", "Refunds", data.summary.refunds],
      ["Summary", "Net revenue", data.summary.netRevenue],
      ["Summary", "Gross profit", data.summary.grossProfit ?? "Unavailable: cost data incomplete"],
      ["Summary", "Approved expenses", data.summary.expenses],
      ["Summary", "Net profit", data.summary.netProfit ?? "Unavailable: cost data incomplete"],
      ...data.salesTrend.map((row) => ["Daily sales", row.date, row.revenue]),
      ...data.topProducts.map((row) => ["Top products", row.name, `${row.quantity} units; ${row.revenue} revenue`]),
      ...data.salesByCashier.map((row) => ["Cashiers", row.name, `${row.transactions} transactions; ${row.revenue} revenue`]),
      ...data.payments.map((row) => ["Payments", row.method, row.amount]),
      ...data.expensesByCategory.map((row) => ["Expenses", row.category, row.amount]),
    ];
    const csv = rows.map((row) => row.map((field) => `"${String(field).replaceAll('"', '""')}"`).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `smart-pos-report-${from}-${to}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };
  if (!canView) return <Navigate to="/" replace />;
  return (
    <section className="page-content report-page">
      <div className="report-heading">
        <PageHeader eyebrow="BRANCH PERFORMANCE" title="Reports" detail="Sales, stock, expenses, and profitability from live branch records." />
        <div className="report-controls">
          <label><span>FROM</span><CalendarDays size={15} /><input type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} /></label>
          <label><span>TO</span><CalendarDays size={15} /><input type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} /></label>
          <Link className="button button-dark" to="/reports/daily">Daily evaluation</Link>
          <button className="button button-dark" onClick={downloadCsv} disabled={!data}><Download size={15} /> Export CSV</button>
        </div>
      </div>
      {!validRange && <div role="alert" className="error-banner">Choose a valid date range. The start date must not be after the end date.</div>}
      {report.isError && <ErrorBanner message={getErrorMessage(report.error)} onRetry={() => void report.refetch()} />}
      {report.isPending && validRange && <div className="report-loading"><LoadingRows /></div>}
      {data && <>
        <div className="metric-grid report-metrics">
          <MetricCard label="SALES REVENUE · EXCL. TAX" value={money(data.summary.revenue)} caption={`${data.summary.transactions} completed transactions`} icon={<CircleDollarSign size={17} />} tone="green" loading={false} />
          <MetricCard label="NET REVENUE" value={money(data.summary.netRevenue)} caption={`${money(data.summary.refunds)} refunded in period`} icon={<RotateCcw size={17} />} loading={false} />
          <MetricCard label="GROSS PROFIT" value={data.summary.grossProfit === null ? "Unavailable" : money(data.summary.grossProfit)} caption={`${data.summary.costCoverage.toFixed(1)}% of sold units have cost data`} icon={<TrendingUp size={17} />} tone={data.summary.grossProfit === null ? "amber" : "green"} loading={false} />
          <MetricCard label="APPROVED EXPENSES" value={money(data.summary.expenses)} caption={`${money(data.summary.pendingExpenses)} pending approval`} icon={<ReceiptText size={17} />} loading={false} />
        </div>
        {data.summary.grossProfit === null && <div className="report-notice">Profit is withheld until cost data is available for every sold and refunded unit in this period. Historical lines without a recorded cost remain unknown.</div>}
        <Suspense fallback={<div className="panel report-panel report-loading">Loading report charts…</div>}>
          <ReportsCharts report={data} from={from} to={to} />
        </Suspense>
        <div className="report-chart-grid">
          <section className="panel report-panel">
            <div className="panel-heading"><div><div className="eyebrow">CASHIER PERFORMANCE</div><h2>Sales by cashier</h2></div></div>
            <div className="product-table-wrap"><table className="product-table"><thead><tr><th>CASHIER</th><th>TRANSACTIONS</th><th>REVENUE</th></tr></thead><tbody>
              {data.salesByCashier.map((cashier) => <tr key={cashier.name}><td>{cashier.name}</td><td>{cashier.transactions}</td><td className="price-cell">{money(cashier.revenue)}</td></tr>)}
            </tbody></table>{!data.salesByCashier.length && <EmptyState title="No sales by cashier" detail="Cashier breakdown appears when sales are recorded." />}</div>
          </section>
          <section className="panel report-panel">
            <div className="panel-heading"><div><div className="eyebrow">BEST SELLERS</div><h2>Top products</h2></div></div>
            <div className="product-table-wrap"><table className="product-table"><thead><tr><th>PRODUCT</th><th>UNITS SOLD</th><th>REVENUE</th></tr></thead><tbody>
              {data.topProducts.map((product) => <tr key={product.sku}><td><div className="report-product"><strong>{product.name}</strong><small>{product.sku}</small></div></td><td>{Number(product.quantity).toLocaleString("en-KE")}</td><td className="price-cell">{money(product.revenue)}</td></tr>)}
            </tbody></table>{!data.topProducts.length && <EmptyState title="No product sales" detail="Product rankings appear when sales are recorded." />}</div>
          </section>
        </div>
        <div className="report-chart-grid">
          <section className="panel report-panel">
            <div className="panel-heading"><div><div className="eyebrow">INVENTORY HEALTH</div><h2>Stock value & low stock</h2></div></div>
            <div className="report-stock-summary"><strong>{money(data.summary.inventoryValue)}</strong><span>Estimated value · {Number(data.summary.inventoryUnits).toLocaleString("en-KE")} units</span></div>
            <div className="product-table-wrap"><table className="product-table"><thead><tr><th>PRODUCT</th><th>AVAILABLE</th><th>REORDER AT</th></tr></thead><tbody>
              {data.lowStock.map((product) => <tr key={product.id}><td><div className="report-product"><strong>{product.name}</strong><small>{product.sku}</small></div></td><td>{Number(product.available).toLocaleString("en-KE")}</td><td>{Number(product.reorderLevel).toLocaleString("en-KE")}</td></tr>)}
            </tbody></table>{!data.lowStock.length && <EmptyState title="Stock looks healthy" detail="No active products are at or below reorder level." />}</div>
          </section>
          <section className="panel report-panel">
            <div className="panel-heading"><div><div className="eyebrow">COSTS & CASH FLOW</div><h2>Period totals</h2></div></div>
            <div className="report-stat-list">
              <div><span>Tax collected</span><strong>{money(data.summary.tax)}</strong></div>
              <div><span>Purchase receipts</span><strong>{money(data.summary.purchaseSpend)}</strong></div>
              <div><span>Net profit</span><strong>{data.summary.netProfit === null ? "Unavailable" : money(data.summary.netProfit)}</strong></div>
              <div><span>Inventory units</span><strong>{Number(data.summary.inventoryUnits).toLocaleString("en-KE")}</strong></div>
              <div><span>Average order</span><strong>{money(data.summary.averageOrder)}</strong></div>
            </div>
            <div className="report-subsection"><div className="eyebrow">EXPENSES BY CATEGORY</div>
              {data.expensesByCategory.length ? data.expensesByCategory.map((expense) => <div className="report-stat-row" key={expense.category}><span>{expense.category}</span><strong>{money(expense.amount)}</strong></div>) : <p className="report-empty-note">No approved expenses in this period.</p>}
            </div>
          </section>
        </div>
      </>}
    </section>
  );
}

export function DailyEvaluationPage({ user }: { user: User }) {
  const [date, setDate] = useState(() => dateInputValue(new Date()));
  const [branchId, setBranchId] = useState("");
  const branches = useQuery({
    queryKey: ["branches"],
    queryFn: async () => (await api.get("/branches")).data as Array<{ id: number; name: string; code: string }>,
  });
  const evaluation = useQuery({
    queryKey: ["daily-evaluation", date, branchId],
    enabled: Boolean(date),
    queryFn: async () => (await api.get("/reports/daily-evaluation", {
      params: { date, ...(branchId ? { branchId: Number(branchId) } : {}) },
    })).data as {
      date: string;
      summary: {
        grossSales: string; completedTransactions: number; averageTransaction: string;
        refunds: string; salesAfterRefunds: string; approvedExpenses: string; salesAfterRefundsAndExpenses: string;
      };
      payments: Array<{ method: string; amount: string; transactions: number }>;
      transactions: Array<{
        id: string; kind: "sale" | "refund" | "expense"; reference: string; amount: string;
        status: string; actor: string; customer: string | null; description: string;
        paymentMethod: string | null; branch: string; createdAt: string;
      }>;
    },
  });
  const data = evaluation.data;
  return <section className="page-content report-page daily-evaluation-page">
    <div className="report-heading">
      <PageHeader eyebrow="DAILY BUSINESS REVIEW" title="Daily evaluation" detail="Review every sale, refund and expense recorded for the selected day." />
      <div className="daily-evaluation-controls">
        <label>Date<input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
        <label>Branch<select value={branchId} onChange={(event) => setBranchId(event.target.value)} disabled={branches.isPending || branches.isError}>
          <option value="">All accessible branches</option>
          {(branches.data ?? []).map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
        </select></label>
        <Link className="button button-dark" to="/reports">Reports</Link>
      </div>
    </div>
    {branches.isError && <ErrorBanner message={getErrorMessage(branches.error)} onRetry={() => void branches.refetch()} />}
    {evaluation.isError && <ErrorBanner message={getErrorMessage(evaluation.error)} onRetry={() => void evaluation.refetch()} />}
    {evaluation.isPending ? <div className="report-loading"><LoadingRows /></div> : data && <>
      <div className="metric-grid report-metrics">
        <MetricCard label="GROSS SALES" value={money(data.summary.grossSales)} caption={`${data.summary.completedTransactions} completed sales`} icon={<CircleDollarSign size={17} />} tone="green" loading={false} />
        <MetricCard label="REFUNDS" value={money(data.summary.refunds)} caption="Completed cash refunds" icon={<RotateCcw size={17} />} loading={false} />
        <MetricCard label="SALES AFTER REFUNDS" value={money(data.summary.salesAfterRefunds)} caption="Gross sales less completed refunds" icon={<TrendingUp size={17} />} tone="green" loading={false} />
        <MetricCard label="APPROVED EXPENSES" value={money(data.summary.approvedExpenses)} caption="Expenses approved for this day" icon={<ReceiptText size={17} />} loading={false} />
        <MetricCard label="AFTER REFUNDS & EXPENSES" value={money(data.summary.salesAfterRefundsAndExpenses)} caption="Simple review figure, not profit" icon={<CircleDollarSign size={17} />} loading={false} />
        <MetricCard label="AVERAGE SALE" value={money(data.summary.averageTransaction)} caption="Average completed transaction" icon={<ShoppingBasket size={17} />} loading={false} />
      </div>
      <div className="report-notice">The after-refunds-and-expenses figure is a simple daily review only; it is not net profit and does not include product costs or other accounting adjustments.</div>
      <div className="report-chart-grid">
        <section className="panel report-panel">
          <div className="panel-heading"><div><div className="eyebrow">PAYMENT BREAKDOWN</div><h2>Completed payments</h2></div></div>
          {data.payments.length ? <div className="report-stat-list">{data.payments.map((payment) => <div key={payment.method}>
            <span>{payment.method.replaceAll("_", " ")} · {payment.transactions} sale(s)</span><strong>{money(payment.amount)}</strong>
          </div>)}</div> : <EmptyState title="No completed payments" detail="Completed payment totals will appear here." />}
        </section>
        <section className="panel report-panel">
          <div className="panel-heading"><div><div className="eyebrow">DAY CHECK</div><h2>Transaction count</h2></div></div>
          <div className="report-stat-list">
            <div><span>All ledger entries</span><strong>{data.transactions.length}</strong></div>
            <div><span>Sales</span><strong>{data.transactions.filter((item) => item.kind === "sale").length}</strong></div>
            <div><span>Refunds</span><strong>{data.transactions.filter((item) => item.kind === "refund").length}</strong></div>
            <div><span>Expenses</span><strong>{data.transactions.filter((item) => item.kind === "expense").length}</strong></div>
          </div>
        </section>
      </div>
      <section className="panel operation-table-panel daily-ledger-panel">
        <div className="panel-heading"><div><div className="eyebrow">COMPLETE DAILY LEDGER</div><h2>{new Date(`${data.date}T00:00:00`).toLocaleDateString("en-KE", { dateStyle: "full" })}</h2></div><span className="count-badge">{data.transactions.length}</span></div>
        <div className="product-table-wrap"><table className="product-table"><thead><tr>
          <th>TYPE</th><th>REFERENCE</th><th>TIME</th><th>BRANCH</th><th>USER</th><th>CUSTOMER / DETAILS</th><th>PAYMENT</th><th>AMOUNT</th><th>STATUS</th>
        </tr></thead><tbody>{data.transactions.map((transaction) => <tr key={transaction.id}>
          <td><span className={`enterprise-status ${transaction.kind === "sale" ? "success" : transaction.kind === "refund" ? "warning" : "neutral"}`}>{transaction.kind}</span></td>
          <td className="sku-cell">{transaction.reference}</td>
          <td>{new Date(transaction.createdAt).toLocaleTimeString("en-KE")}</td>
          <td>{transaction.branch}</td><td>{transaction.actor}</td>
          <td>{transaction.kind === "sale" ? `${transaction.customer ?? "Walk-in"} · ${transaction.description}` : transaction.description}</td>
          <td>{transaction.paymentMethod?.replaceAll("_", " ") || "—"}</td>
          <td className="price-cell">{money(transaction.amount)}</td>
          <td><span className={`enterprise-status ${transaction.status === "completed" || transaction.status === "approved" ? "success" : transaction.status === "rejected" || transaction.status === "cancelled" ? "danger" : "warning"}`}>{transaction.status.replaceAll("_", " ")}</span></td>
        </tr>)}</tbody></table>
          {!data.transactions.length && <EmptyState title="No activity recorded" detail="No sales, refunds or expenses were recorded for this date and branch selection." />}
        </div>
      </section>
    </>}
    {user.roles.includes("admin") && <p className="daily-evaluation-footnote">Administrator view includes all branches. Other authorized users see only their assigned branches.</p>}
  </section>;
}

export function ComparisonsPage() {
  const [defaults] = useState(() => {
    const to = new Date();
    const from = new Date(to);
    from.setDate(from.getDate() - 29);
    const previousTo = new Date(from);
    previousTo.setDate(previousTo.getDate() - 1);
    const previousFrom = new Date(previousTo);
    previousFrom.setDate(previousFrom.getDate() - 29);
    return {
      from: dateInputValue(from), to: dateInputValue(to),
      previousFrom: dateInputValue(previousFrom), previousTo: dateInputValue(previousTo),
    };
  });
  const [type, setType] = useState<"sales" | "profit" | "expenses" | "products" | "stock" | "branches" | "cashiers">("sales");
  const [from, setFrom] = useState(defaults.from);
  const [to, setTo] = useState(defaults.to);
  const [previousFrom, setPreviousFrom] = useState(defaults.previousFrom);
  const [previousTo, setPreviousTo] = useState(defaults.previousTo);
  const [branchId, setBranchId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [cashierId, setCashierId] = useState("");
  const options = useQuery({
    queryKey: ["report-comparison-options"],
    queryFn: async () => (await api.get<{
      branches: Array<{ id: number; name: string; code: string }>;
      categories: Array<{ id: number; name: string }>;
      cashiers: Array<{ id: number; name: string }>;
    }>("/reports/comparisons/options")).data,
  });
  const categoryApplicable = ["sales", "profit", "products", "stock"].includes(type);
  const cashierApplicable = ["sales", "profit", "products", "cashiers"].includes(type);
  const validRange = Boolean(from && to && previousFrom && previousTo
    && from <= to && previousFrom <= previousTo
    && (Date.parse(to) - Date.parse(from)) / 86_400_000 < 366
    && (Date.parse(previousTo) - Date.parse(previousFrom)) / 86_400_000 < 366);
  const report = useQuery({
    queryKey: ["report-comparison", type, from, to, previousFrom, previousTo, branchId, categoryId, cashierId],
    enabled: validRange,
    queryFn: async () => (await api.get<ReportComparisonResponse>("/reports/comparisons", {
      params: {
        type, from, to, previousFrom, previousTo,
        ...(branchId ? { branchId: Number(branchId) } : {}),
        ...(categoryApplicable && categoryId ? { categoryId: Number(categoryId) } : {}),
        ...(cashierApplicable && cashierId ? { cashierId: Number(cashierId) } : {}),
      },
    })).data,
  });
  const data = report.data;
  const formatMetric = (key: string, value: string | null) => {
    if (value === null) return "Unavailable";
    if (key === "transactions" || key === "count") return Number(value).toLocaleString("en-KE");
    if (key === "costCoverage") return `${Number(value).toLocaleString("en-KE", { maximumFractionDigits: 1 })}%`;
    if (["units", "netMovement", "movementVolume", "inbound", "outbound"].includes(key)) {
      return Number(value).toLocaleString("en-KE", { maximumFractionDigits: 3 });
    }
    return money(value);
  };
  const metricLabels: Record<string, string> = {
    revenue: "Revenue", refunds: "Refunds", netRevenue: "Net revenue", transactions: "Transactions",
    grossProfit: "Gross profit", netProfit: "Net profit", costCoverage: "Cost coverage (%)",
    expenses: "Expenses", count: type === "stock" ? "Movements" : type === "expenses" ? "Expense records" : "Records",
    units: "Units sold", netMovement: "Net movement", movementVolume: "Movement volume",
    inbound: "Inbound units", outbound: "Outbound units",
  };
  const metricLabel = (key: string) => metricLabels[key] ?? key.replaceAll(/([A-Z])/g, " $1").replace(/^./, (letter) => letter.toUpperCase());
  const percentChange = (current: string | null, previous: string | null) => {
    if (current === null || previous === null) return null;
    const currentValue = Number(current);
    const previousValue = Number(previous);
    if (previousValue === 0) return currentValue === 0 ? 0 : null;
    return ((currentValue - previousValue) / Math.abs(previousValue)) * 100;
  };
  const formatChange = (current: string | null, previous: string | null) => {
    const change = percentChange(current, previous);
    if (change === null) return "New / unavailable";
    return `${change > 0 ? "+" : ""}${change.toFixed(1)}%`;
  };
  const metricRows = data ? Object.entries(data.current.summary).map(([key, current]) => ({
    key, label: metricLabel(key), current, previous: data.previous.summary[key] ?? null,
  })) : [];
  const currentRows = new Map((data?.current.rows ?? []).map((row) => [row.label, row]));
  const previousRows = new Map((data?.previous.rows ?? []).map((row) => [row.label, row]));
  const detailRows = [...new Set([...currentRows.keys(), ...previousRows.keys()])].map((label) => ({
    label,
    current: currentRows.get(label)?.value ?? null,
    previous: previousRows.get(label)?.value ?? null,
    kind: currentRows.get(label)?.kind ?? previousRows.get(label)?.kind ?? "currency",
  }));
  const chartRows = (detailRows.length ? detailRows : metricRows.map((row) => ({
    label: row.label, current: row.current, previous: row.previous, kind: "currency",
  }))).slice(0, 15).map((row) => ({
    label: row.label,
    current: row.current === null ? null : Number(row.current),
    previous: row.previous === null ? null : Number(row.previous),
  })).filter((row) => row.current !== null || row.previous !== null);
  const hasPeriodActivity = (period: ReportComparisonPeriod) => {
    if (type === "stock" || type === "expenses") return Number(period.summary.count ?? 0) > 0;
    if (type === "sales") return Number(period.summary.revenue ?? 0) !== 0 || Number(period.summary.refunds ?? 0) !== 0;
    if (type === "branches") return Number(period.summary.transactions ?? 0) > 0 || Number(period.summary.expenses ?? 0) !== 0;
    if (type === "profit") return Number(period.summary.transactions ?? 0) > 0 || Number(period.summary.expenses ?? 0) !== 0;
    return Number(period.summary.transactions ?? 0) > 0;
  };
  const noComparisonRecords = Boolean(data && !hasPeriodActivity(data.current) && !hasPeriodActivity(data.previous));
  const exportCsv = () => {
    if (!data) return;
    const rows = [
      ["Comparison type", type],
      ["Current period", `${from} to ${to}`],
      ["Previous period", `${previousFrom} to ${previousTo}`],
      ["Metric", "Current", "Previous", "Change (%)"],
      ...metricRows.map((row) => [
        row.label, row.current ?? "Unavailable", row.previous ?? "Unavailable",
        formatChange(row.current, row.previous),
      ]),
      ["Breakdown", "Current", "Previous", "Change (%)"],
      ...detailRows.map((row) => [
        row.label, row.current ?? "Unavailable", row.previous ?? "Unavailable",
        formatChange(row.current, row.previous),
      ]),
    ];
    const csv = rows.map((row) => row.map((field) => `"${String(field).replaceAll('"', '""')}"`).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `smart-pos-${type}-comparison-${from}-${to}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };
  return <section className="page-content report-page comparisons-page">
    <div className="report-heading">
      <PageHeader eyebrow="PERFORMANCE ANALYTICS" title="Comparisons" detail="Compare actual Smart POS records across two periods." />
      <button className="button button-dark" onClick={exportCsv} disabled={!data}><Download size={15} /> Export CSV</button>
    </div>
    <section className="panel comparison-filters" aria-label="Comparison filters">
      <label>Comparison type<select value={type} onChange={(event) => setType(event.target.value as typeof type)}>
        <option value="sales">Sales comparison</option><option value="profit">Profit comparison</option>
        <option value="expenses">Expenses comparison</option><option value="products">Product performance</option>
        <option value="stock">Stock movement</option><option value="branches">Branch performance</option>
        <option value="cashiers">Cashier performance</option>
      </select></label>
      <label>Current period · from<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
      <label>Current period · to<input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
      <label>Previous period · from<input type="date" value={previousFrom} onChange={(event) => setPreviousFrom(event.target.value)} /></label>
      <label>Previous period · to<input type="date" value={previousTo} onChange={(event) => setPreviousTo(event.target.value)} /></label>
      <label>Branch<select value={branchId} onChange={(event) => setBranchId(event.target.value)} disabled={options.isPending || options.isError}>
        <option value="">All accessible branches</option>{options.data?.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name} · {branch.code}</option>)}
      </select></label>
      {categoryApplicable && <label>Product category<select value={categoryId} onChange={(event) => setCategoryId(event.target.value)} disabled={options.isPending || options.isError}>
        <option value="">All categories</option>{options.data?.categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
      </select></label>}
      {cashierApplicable && <label>Cashier<select value={cashierId} onChange={(event) => setCashierId(event.target.value)} disabled={options.isPending || options.isError}>
        <option value="">All cashiers</option>{options.data?.cashiers.map((cashier) => <option key={cashier.id} value={cashier.id}>{cashier.name}</option>)}
      </select></label>}
    </section>
    {!validRange && <div role="alert" className="error-banner">Choose valid date ranges of no more than 366 days each.</div>}
    {options.isError && <ErrorBanner message={getErrorMessage(options.error)} onRetry={() => void options.refetch()} />}
    {report.isError && <ErrorBanner message={getErrorMessage(report.error)} onRetry={() => void report.refetch()} />}
    {report.isPending && validRange && <div className="report-loading"><LoadingRows /></div>}
    {data && <>
      <div className="comparison-summary-grid">
        {metricRows.map((row) => <article className="comparison-summary-card" key={row.key}>
          <span>{row.label}</span><strong>{formatMetric(row.key, row.current)}</strong>
          <small>Previous: {formatMetric(row.key, row.previous)} · {formatChange(row.current, row.previous)}</small>
        </article>)}
      </div>
      {noComparisonRecords && <div className="report-notice">No matching activity was recorded in either selected period.</div>}
      {data.current.notes?.[0] && <div className="report-notice">{data.current.notes[0]}</div>}
      {type === "profit" && !data.current.notes?.length
        && (data.current.summary.grossProfit === null || data.previous.summary.grossProfit === null)
        && <div className="report-notice">Profit is unavailable because product cost data is incomplete for at least one selected period.</div>}
      <section className="panel report-panel comparison-chart-panel">
        <div className="panel-heading"><div><div className="eyebrow">PERIOD COMPARISON</div><h2>{type.replaceAll("_", " ")} · current vs previous</h2></div></div>
        {chartRows.length && !noComparisonRecords ? <Suspense fallback={<div className="report-loading">Loading comparison chart…</div>}>
          <ReportComparisonChart rows={chartRows} valueKind={type === "stock" ? "quantity" : "currency"} />
        </Suspense> : <EmptyState
          title={type === "profit" && !noComparisonRecords ? "Profit unavailable" : "No comparison data"}
          detail={type === "profit" && !noComparisonRecords
            ? "Cost snapshots are incomplete for one or both selected periods."
            : "There are no matching records in either selected period."}
        />}
      </section>
      <section className="panel operation-table-panel comparison-table-panel">
        <div className="panel-heading"><div><div className="eyebrow">SIDE-BY-SIDE RESULTS</div><h2>Comparison table</h2></div></div>
        <div className="product-table-wrap"><table className="product-table">
          <thead><tr><th>METRIC / RECORD</th><th>CURRENT PERIOD</th><th>PREVIOUS PERIOD</th><th>CHANGE</th></tr></thead>
          <tbody>
            {metricRows.map((row) => <tr key={row.key}>
              <td>{row.label}</td><td>{formatMetric(row.key, row.current)}</td><td>{formatMetric(row.key, row.previous)}</td>
              <td>{formatChange(row.current, row.previous)}</td>
            </tr>)}
            {detailRows.map((row) => <tr key={row.label}>
              <td>{row.label}</td>
              <td>{row.current === null ? "—" : row.kind === "quantity" ? Number(row.current).toLocaleString("en-KE", { maximumFractionDigits: 3 }) : money(row.current)}</td>
              <td>{row.previous === null ? "—" : row.kind === "quantity" ? Number(row.previous).toLocaleString("en-KE", { maximumFractionDigits: 3 }) : money(row.previous)}</td>
              <td>{formatChange(row.current, row.previous)}</td>
            </tr>)}
          </tbody>
        </table></div>
        {!metricRows.length && !detailRows.length && <EmptyState title="No comparison data" detail="There are no matching records in either selected period." />}
      </section>
    </>}
  </section>;
}
