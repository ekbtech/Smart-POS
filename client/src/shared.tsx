import { Plus, ShoppingBasket, Download, Printer } from "lucide-react";
import type { ReactNode } from "react";
import { type User } from "./api";
import { type SaleReceipt } from "./thermal-printer";

export const money = (value: string | number) => new Intl.NumberFormat("en-KE", {
  style: "currency", currency: "KES", maximumFractionDigits: 2,
}).format(Number(value));

export const dateInputValue = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

export function canCreateManualPurchaseOrder(user: User): boolean {
  return user.roles.some((role) => ["admin", "cashier", "manager", "procurement_officer"].includes(role));
}

export function AccessDeniedPage() {
  return <section className="page-content"><div className="panel access-denied-panel">
    <div className="eyebrow">ACCESS RESTRICTED</div>
    <h1>Access not assigned</h1>
    <p>Your account does not currently have access to an available workspace. Contact an administrator to review your role and permissions.</p>
  </div></section>;
}

export function csvCell(value: string | number | null): string {
  const raw = value === null ? "" : String(value);
  const text = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function downloadCsv(filename: string, rows: Array<Array<string | number | null>>) {
  const contents = `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}`;
  const url = URL.createObjectURL(new Blob([contents], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function ReceiptDialog({
  receipt,
  width,
  onWidthChange,
  onClose,
  onNewSale,
  allowPrinting = true,
}: {
  receipt: SaleReceipt;
  width: "58mm" | "80mm";
  onWidthChange: (width: "58mm" | "80mm") => void;
  onClose: () => void;
  onNewSale?: () => void;
  allowPrinting?: boolean;
}) {
  const printReceipt = () => window.print();
  const amountPaid = receipt.payments
    .filter((payment) => payment.status === "completed")
    .reduce((total, payment) => total + Number(payment.amount), 0);
  const changeDue = Number(receipt.sale.changeDue);
  return <div className="receipt-backdrop">
    <section className={`receipt-dialog receipt-${width === "58mm" ? "58" : "80"}`} role="dialog" aria-modal="true" aria-label="Sale receipt">
      <div className="receipt-toolbar no-print">
        <label>Paper size<select value={width} onChange={(event) => onWidthChange(event.target.value as "58mm" | "80mm")}><option value="58mm">58 mm</option><option value="80mm">80 mm</option></select></label>
        {allowPrinting && <>
          <button onClick={printReceipt}><Printer size={16} /> Print</button>
          <button onClick={printReceipt}><Download size={16} /> Print / Save PDF</button>
        </>}
        {onNewSale && <button className="receipt-next-sale" onClick={onNewSale}><Plus size={16} /> Start New Sale</button>}
        <button className="receipt-close" onClick={onClose}>Close</button>
      </div>
      {onNewSale && <div className="receipt-ready-note no-print" role="status">Receipt ready. Print it now or start your next sale.</div>}
      <article className={`receipt-paper paper-${width === "58mm" ? "58" : "80"}`}>
        <header className="receipt-brand">
          {receipt.business.logoUrl
            ? <img className="receipt-logo" src={receipt.business.logoUrl} alt={`${receipt.business.name} logo`} />
            : <span className="receipt-business-mark">{receipt.business.name.slice(0, 1).toUpperCase()}</span>}
          <strong>{receipt.business.name}</strong>
          <small>{receipt.sale.branch}</small>
          <small>{receipt.business.phone} · {receipt.business.address}</small>
        </header>
        <div className="receipt-meta">
          <div><span>RECEIPT</span><strong>{receipt.sale.receiptNumber}</strong></div>
          <div><span>TRANSACTION</span><strong>#{receipt.sale.id}</strong></div>
          <div><span>DATE</span><strong>{new Date(receipt.sale.createdAt).toLocaleString("en-KE")}</strong></div>
          <div><span>CASHIER</span><strong>{receipt.sale.cashier}</strong></div>
          {receipt.sale.customer && <div><span>CUSTOMER</span><strong>{receipt.sale.customer}</strong></div>}
        </div>
        <table className="receipt-items"><thead><tr><th>ITEM</th><th>QTY</th><th>TOTAL</th></tr></thead><tbody>
          {receipt.items.map((item) => <tr key={item.id}><td><strong>{item.name}</strong><small>{item.sku} · {money(item.unitPrice)} each</small></td><td>{Number(item.quantity).toLocaleString("en-KE")}</td><td>{money(item.lineTotal)}</td></tr>)}
        </tbody></table>
        <div className="receipt-totals">
          <div><span>Subtotal</span><strong>{money(receipt.sale.subtotal)}</strong></div>
          <div><span>Discount</span><strong>-{money(receipt.sale.discount)}</strong></div>
          <div><span>VAT / Tax</span><strong>{money(receipt.sale.tax)}</strong></div>
          <div className="receipt-total"><span>TOTAL</span><strong>{money(receipt.sale.total)}</strong></div>
        </div>
        <div className="receipt-payment">
          <strong>PAYMENT</strong>
          {receipt.payments.map((payment, index) => <div key={`${payment.method}-${index}`}><span>{payment.method.replaceAll("_", " ").toUpperCase()}</span><strong>{money(payment.amount)}</strong>{payment.reference && <small>Ref: {payment.reference}</small>}</div>)}
          <div><span>Amount paid</span><strong>{money(amountPaid)}</strong></div>
          {receipt.payments.some((payment) => payment.method === "cash") && <div><span>Amount received</span><strong>{money(receipt.sale.cashReceived ?? receipt.sale.total)}</strong></div>}
          <div><span>{changeDue > 0 ? "Change" : "Balance"}</span><strong>{money(changeDue)}</strong></div>
        </div>
        <footer className="receipt-thanks">Thank you for shopping with us!</footer>
      </article>
    </section>
  </div>;
}

export function PageHeader({ eyebrow, title, detail, actions }: { eyebrow: string; title: string; detail: string; actions?: ReactNode }) {
  return <div className="page-heading"><div><div className="eyebrow"><span className="eyebrow-dot" /> {eyebrow}</div><h1>{title}<span className="heading-period">.</span></h1><p>{detail}</p></div>{actions}</div>;
}

export function MetricCard({ label, value, caption, icon, tone, loading }: { label: string; value: string; caption: string; icon: ReactNode; tone?: string; loading: boolean }) {
  return <div className={`metric-card ${tone ?? ""}`}><div className="metric-top"><span>{label}</span><div className="metric-icon">{icon}</div></div><div className={`metric-value ${loading ? "skeleton" : ""}`}>{loading ? " " : value}</div><div className="metric-caption">{caption}</div></div>;
}

export function ErrorBanner({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <div role="alert" className="error-banner"><span>{message}</span><button onClick={onRetry}>Dismiss</button></div>;
}

export function EmptyState({ title, detail }: { title: string; detail: string }) {
  return <div className="empty-state"><div className="empty-state-icon"><ShoppingBasket size={19} /></div><strong>{title}</strong><span>{detail}</span></div>;
}

export function LoadingRows() {
  return <div className="loading-rows">{[1, 2, 3].map((item) => <div key={item}><i /><span /><b /></div>)}</div>;
}
