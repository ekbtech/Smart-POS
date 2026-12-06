import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, getErrorMessage, type User } from "../../api";
import { type SaleReceipt } from "../../thermal-printer";
import { SpreadsheetGrid } from "../../SpreadsheetGrid";
import { RecordModal as RecordEditModal } from "../../RecordModal";
import { EmptyState, ErrorBanner, LoadingRows, PageHeader, ReceiptDialog, money } from "../../shared";

export function SalesPage({ user }: { user: User }) {
  const query = useQueryClient();
  const isAdmin = user.roles.includes("admin");
  const canViewAll = isAdmin || user.modules?.includes("transaction_all") === true;
  const canViewDetails = user.modules?.includes("transaction_details") === true;
  const canReprint = user.modules?.includes("transaction_reprint") === true;
  const canExport = user.modules?.includes("transaction_export") === true;
  const canCancel = user.modules?.includes("transaction_cancel") === true;
  const canRefund = user.modules?.includes("transaction_refund") === true;
  const canVerifyBankTransfer = isAdmin;
  const [detailSelected, setDetailSelected] = useState<number | null>(null);
  const [refundSelected, setRefundSelected] = useState<number | null>(null);
  const [receiptSelected, setReceiptSelected] = useState<number | null>(null);
  const [receiptWidth, setReceiptWidth] = useState<"58mm" | "80mm">("80mm");
  const [searchText, setSearchText] = useState("");
  const [cashierFilter, setCashierFilter] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [branchId, setBranchId] = useState("");
  const [reason, setReason] = useState("");
  const [quantities, setQuantities] = useState<Record<number, string>>({});
  const [error, setError] = useState("");
  const filters = {
    q: searchText, cashier: cashierFilter, from: fromDate, to: toDate,
    paymentMethod, status: statusFilter, branchId,
  };
  const sales = useQuery({ queryKey: ["sales", filters], queryFn: async () => (await api.get<{ sales: Array<{
    id: number; receiptNumber: string; branch: string; branchId: number; subtotal: string; discount: string; tax: string;
    total: string; amountPaid: string; cashReceived: string | null; changeDue: string; status: string; createdAt: string;
    cashierId: number; cashier: string; customer: string | null; itemCount: number; paymentMethod: string | null;
  }> }>("/sales", { params: filters })).data.sales });
  const branches = useQuery({
    queryKey: ["transaction-branches"],
    enabled: isAdmin,
    queryFn: async () => (await api.get<{ branches: Array<{ id: number; name: string; code: string }> }>("/staff/branches")).data.branches,
  });
  const refunds = useQuery({ queryKey: ["refunds"], enabled: canRefund, queryFn: async () => (await api.get<{ refunds: Array<{
    id: number; refundNumber: string; receiptNumber: string; reason: string; total: string;
    createdAt: string; createdBy: string;
  }> }>("/refunds")).data.refunds });
  const detail = useQuery({
    queryKey: ["sale-detail", detailSelected],
    enabled: detailSelected !== null,
    queryFn: async () => (await api.get<SaleReceipt>(`/sales/${detailSelected}`)).data,
  });
  const refundDetail = useQuery({
    queryKey: ["sale-refund-detail", refundSelected],
    enabled: refundSelected !== null,
    queryFn: async () => (await api.get<SaleReceipt>(`/sales/${refundSelected}`)).data,
  });
  const receiptQuery = useQuery({
    queryKey: ["sale-receipt", receiptSelected],
    enabled: receiptSelected !== null,
    queryFn: async () => (await api.get<SaleReceipt>(`/sales/${receiptSelected}/receipt`)).data,
  });
  const bankVerifications = useQuery({
    queryKey: ["bank-transfer-verifications"],
    enabled: canVerifyBankTransfer,
    queryFn: async () => (await api.get<{ verifications: Array<{
      id: number; cashierId: number; cashier: string; reference: string; amount: string; createdAt: string;
    }> }>("/bank-transfer-verifications")).data.verifications,
  });
  const reviewBankTransfer = useMutation({
    mutationFn: ({ id, decision }: { id: number; decision: "approved" | "rejected" }) =>
      api.post(`/bank-transfer-verifications/${id}/decision`, { decision }),
    onSuccess: () => void query.invalidateQueries({ queryKey: ["bank-transfer-verifications"] }),
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const refund = useMutation({
    mutationFn: () => api.post(`/sales/${refundSelected}/refunds`, {
      reason,
      items: Object.entries(quantities).filter(([, quantity]) => Number(quantity) > 0)
        .map(([saleItemId, quantity]) => ({ saleItemId: Number(saleItemId), quantity })),
    }),
    onSuccess: () => {
      setError("");
      setRefundSelected(null);
      setReason("");
      setQuantities({});
      void query.invalidateQueries({ queryKey: ["sales"] });
      void query.invalidateQueries({ queryKey: ["inventory"] });
      void query.invalidateQueries({ queryKey: ["inventory-summary"] });
      void query.invalidateQueries({ queryKey: ["products"] });
      void query.invalidateQueries({ queryKey: ["refunds"] });
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const cancel = useMutation({
    mutationFn: ({ id, reason: cancelReason }: { id: number; reason: string }) =>
      api.post(`/sales/${id}/cancel`, { reason: cancelReason }),
    onSuccess: () => {
      setError("");
      void query.invalidateQueries({ queryKey: ["sales"] });
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const exportTransactions = useMutation({
    mutationFn: async () => api.get<Blob>("/sales/export", { params: filters, responseType: "blob" }),
    onSuccess: ({ data }) => {
      const url = URL.createObjectURL(data);
      const link = document.createElement("a");
      link.href = url;
      link.download = "transaction-history.csv";
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const cancelTransaction = (id: number) => {
    const cancelReason = window.prompt("Enter the reason for cancelling this pending transaction:");
    if (cancelReason === null) return;
    if (cancelReason.trim().length < 3) {
      setError("Enter a cancellation reason of at least 3 characters.");
      return;
    }
    setError("");
    cancel.mutate({ id, reason: cancelReason.trim() });
  };
  const estimateRefundCents = (item: SaleReceipt["items"][number], requested: number) => {
    const soldQuantity = Number(item.quantity);
    const refundedAmountCents = Math.round(Number(item.refundedAmount ?? 0) * 100);
    const lineTotalCents = Math.round(Number(item.lineTotal) * 100);
    const remainingQuantity = Number((soldQuantity - Number(item.refunded ?? 0)).toFixed(3));
    return requested >= remainingQuantity - 1e-8
      ? lineTotalCents - refundedAmountCents
      : Math.floor(lineTotalCents * requested / soldQuantity + 1e-8);
  };
  const refundTotals = refundDetail.data?.items.reduce((totals, item) => {
    const rawQuantity = quantities[item.id]?.trim() ?? "";
    if (!rawQuantity) return totals;
    const requested = Number(rawQuantity);
    const soldQuantity = Number(item.quantity);
    const remainingQuantity = Number((soldQuantity - Number(item.refunded ?? 0)).toFixed(3));
    if (!Number.isFinite(requested) || requested < 0 || requested > remainingQuantity) {
      return { ...totals, valid: false };
    }
    if (requested === 0) return totals;
    return {
      quantity: totals.quantity + requested,
      refundCents: totals.refundCents + estimateRefundCents(item, requested),
      valid: totals.valid,
    };
  }, { quantity: 0, refundCents: 0, valid: true });
  const closeRefund = () => {
    if (refund.isPending) return;
    const hasChanges = Boolean(reason.trim()) || Object.values(quantities).some((quantity) => quantity.trim());
    if (hasChanges && !window.confirm("Discard the refund details you entered?")) return;
    setRefundSelected(null);
    setReason("");
    setQuantities({});
    setError("");
  };
  return <section className="page-content operations-page"><PageHeader eyebrow="TRANSACTION HISTORY" title="Transaction History" detail="Search receipts, inspect items and payments, and review authorized returns." />
    {error && detailSelected === null && refundSelected === null && <ErrorBanner message={error} onRetry={() => setError("")} />}
    {sales.isError && <ErrorBanner message={getErrorMessage(sales.error)} onRetry={() => void sales.refetch()} />}
    {refunds.isError && canRefund && <ErrorBanner message={getErrorMessage(refunds.error)} onRetry={() => void refunds.refetch()} />}
    {detailSelected !== null && <RecordEditModal title={`Receipt ${detail.data?.sale.receiptNumber ?? "…"}`}
      onRequestClose={() => setDetailSelected(null)}
      actions={<button type="button" className="button button-light" onClick={() => setDetailSelected(null)}>Close</button>}>
      <section className="panel operation-form-panel">
      <div className="eyebrow">TRANSACTION DETAILS</div>
      {detail.isError && <ErrorBanner message={getErrorMessage(detail.error)} onRetry={() => void detail.refetch()} />}
      {detail.isPending ? <LoadingRows /> : detail.data && <>
        <div className="transaction-detail-summary">
          <div><span>Transaction</span><strong>#{detail.data.sale.id}</strong></div>
          <div><span>Date</span><strong>{new Date(detail.data.sale.createdAt).toLocaleString("en-KE")}</strong></div>
          <div><span>Cashier</span><strong>{detail.data.sale.cashier}</strong></div>
          <div><span>Customer</span><strong>{detail.data.sale.customer ?? "Walk-in"}</strong></div>
          <div><span>Subtotal</span><strong>{money(detail.data.sale.subtotal)}</strong></div>
          <div><span>Discount</span><strong>{money(detail.data.sale.discount)}</strong></div>
          <div><span>Tax</span><strong>{money(detail.data.sale.tax)}</strong></div>
          <div><span>Total</span><strong>{money(detail.data.sale.total)}</strong></div>
          <div><span>Change</span><strong>{money(detail.data.sale.changeDue)}</strong></div>
          <div><span>Status</span><strong>{detail.data.sale.status}</strong></div>
        </div>
        <div className="product-table-wrap"><table className="product-table"><thead><tr><th>PRODUCT</th><th>SKU</th><th>QUANTITY</th><th>UNIT PRICE</th><th>LINE TOTAL</th></tr></thead><tbody>
          {detail.data.items.map((item) => <tr key={item.id}><td>{item.name}</td><td>{item.sku}</td><td>{Number(item.quantity).toLocaleString("en-KE")}</td><td>{money(item.unitPrice)}</td><td className="price-cell">{money(item.lineTotal)}</td></tr>)}
        </tbody></table></div>
        <div className="transaction-payment-list"><strong>Payment methods</strong>{detail.data.payments.map((payment, index) => <span key={`${payment.method}-${index}`}>{payment.method.replaceAll("_", " ")} · {money(payment.amount)} · {payment.status}</span>)}
          <span>Cash received · {money(detail.data.sale.cashReceived ?? "0")}</span>
        </div>
      </>}
      </section>
    </RecordEditModal>}
    {refundSelected !== null && <RecordEditModal title={`Refund · Receipt ${refundDetail.data?.sale.receiptNumber ?? "…"}`}
      closeDisabled={refund.isPending} onRequestClose={closeRefund}
      actions={<>
        <button type="button" className="button button-light" disabled={refund.isPending} onClick={closeRefund}>Cancel</button>
        {refundDetail.data && <button type="submit" form="sale-refund-form" className="button button-dark"
          disabled={refund.isPending || !refundTotals?.valid || !refundTotals.quantity}>
          {refund.isPending ? "Processing refund…" : "Confirm cash refund"}
        </button>}
      </>}>
      <section className="panel operation-form-panel">
      <div className="eyebrow">RETURN ITEMS</div>
      {error && <ErrorBanner message={error} onRetry={() => setError("")} />}
      {refundDetail.isError && <ErrorBanner message={getErrorMessage(refundDetail.error)} onRetry={() => void refundDetail.refetch()} />}
      {refundDetail.isPending ? <LoadingRows /> : refundDetail.data && <form id="sale-refund-form" className="return-form" onSubmit={(event) => {
        event.preventDefault();
        if (!refundTotals?.valid || !refundTotals.quantity) {
          setError("Enter valid return quantities within the remaining amount for each item.");
          return;
        }
        setError("");
        refund.mutate();
      }}>
        <p>Enter the quantity to return for each item. Refund is paid in cash and stock is restored after approval.</p>
        <div className="product-table-wrap spreadsheet-grid-wrap refund-entry-grid-wrap">
          <SpreadsheetGrid className="refund-entry-grid">
            <thead><tr><th>No.</th><th>Product</th><th>Remaining Qty</th><th>Original Line Total</th><th>Return Qty</th><th>Estimated Refund</th></tr></thead>
            <tbody>{refundDetail.data.items.map((item, index) => {
              const remaining = Number((Number(item.quantity) - Number(item.refunded ?? 0)).toFixed(3));
              const requested = Number(quantities[item.id] ?? 0);
              const validQuantity = Number.isFinite(requested) && requested >= 0 && requested <= remaining;
              return <tr key={item.id}>
                <td>{index + 1}</td><td>{item.name} · {item.sku}</td><td>{remaining.toFixed(3)}</td>
                <td>{money(item.lineTotal)}</td>
                <td><input aria-label={`Quantity to return for ${item.name}`} type="number" step="0.001" min="0" max={remaining}
                  value={quantities[item.id] ?? ""} onChange={(event) => setQuantities({ ...quantities, [item.id]: event.target.value })} /></td>
                <td>{validQuantity && requested > 0
                  ? money(estimateRefundCents(item, requested) / 100)
                  : validQuantity ? money(0) : "—"}</td>
              </tr>;
            })}</tbody>
            <tfoot><tr><th colSpan={4}>Total return quantity</th>
              <th>{refundTotals?.quantity.toLocaleString("en-KE", { maximumFractionDigits: 3 }) ?? "0"}</th>
              <th>{money((refundTotals?.refundCents ?? 0) / 100)}</th>
            </tr></tfoot>
          </SpreadsheetGrid>
        </div>
        <label className="return-reason">Reason<input required minLength={3} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Reason for refund" /></label>
      </form>}
      </section>
    </RecordEditModal>}
    {canVerifyBankTransfer && <section className="panel operation-table-panel"><div className="panel-heading"><div><div className="eyebrow">BANK SETTLEMENT REVIEW</div><h2>Pending transfer verification</h2></div></div>
      <p className="bank-review-notice">Check each reference against the bank statement before approving it. Approval authorizes a cashier to complete a sale for this exact amount.</p>
      {bankVerifications.isError && <ErrorBanner message={getErrorMessage(bankVerifications.error)} onRetry={() => void bankVerifications.refetch()} />}
      <div className="product-table-wrap"><table className="product-table"><thead><tr><th>REFERENCE</th><th>CASHIER</th><th>SUBMITTED</th><th>AMOUNT</th><th>REVIEW</th></tr></thead><tbody>{bankVerifications.data?.map((transfer) => <tr key={transfer.id}><td className="sku-cell">{transfer.reference}</td><td>{transfer.cashier}</td><td>{new Date(transfer.createdAt).toLocaleString("en-KE")}</td><td className="price-cell">{money(transfer.amount)}</td><td className="row-actions"><button className="small-action" disabled={reviewBankTransfer.isPending} onClick={() => {
        if (window.confirm(`Confirm that transfer ${transfer.reference} for ${money(transfer.amount)} is visible in the bank account?`)) {
          reviewBankTransfer.mutate({ id: transfer.id, decision: "approved" });
        }
      }}>Approve verified</button><button className="small-action reject-action" disabled={reviewBankTransfer.isPending} onClick={() => reviewBankTransfer.mutate({ id: transfer.id, decision: "rejected" })}>Reject</button></td></tr>)}</tbody></table>{!bankVerifications.isPending && !bankVerifications.data?.length && <EmptyState title="No transfers awaiting review" detail="Cashiers' bank transfer verification requests will appear here." />}</div>
    </section>}
    <section className="panel operation-table-panel"><div className="products-toolbar"><div><div className="eyebrow">REGISTER TRANSACTIONS</div><h2>Sales and receipts</h2></div>
      {canExport && <button className="button button-dark" disabled={exportTransactions.isPending} onClick={() => exportTransactions.mutate()}>{exportTransactions.isPending ? "Exporting…" : "Export CSV"}</button>}
    </div>
      <div className="sales-search-bar">
        <label>Receipt, transaction or customer<input value={searchText} onChange={(event) => setSearchText(event.target.value)} placeholder="Receipt number, ID, customer" /></label>
        {canViewAll && <label>Cashier<input value={cashierFilter} onChange={(event) => setCashierFilter(event.target.value)} placeholder="Filter by cashier name" /></label>}
        {isAdmin && <label>Branch<select value={branchId} onChange={(event) => setBranchId(event.target.value)}><option value="">All branches</option>{branches.data?.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label>}
        <label>From<input type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} /></label>
        <label>To<input type="date" value={toDate} onChange={(event) => setToDate(event.target.value)} /></label>
        <label>Payment method<select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}><option value="">All methods</option><option value="cash">Cash</option><option value="mpesa">M-Pesa</option><option value="card">Card</option><option value="bank_transfer">Bank transfer</option><option value="credit">Credit</option></select></label>
        <label>Status<select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="">All statuses</option><option value="completed">Completed</option><option value="pending">Pending</option><option value="cancelled">Cancelled</option><option value="refunded">Refunded</option></select></label>
      </div>
      <div className="product-table-wrap"><table className="product-table"><thead><tr>
        <th>RECEIPT / ID</th><th>DATE &amp; TIME</th>{canViewAll && <th>BRANCH</th>}<th>CASHIER</th><th>CUSTOMER</th><th>PRODUCTS</th>
        <th>SUBTOTAL</th><th>DISCOUNT</th><th>TAX</th><th>TOTAL</th><th>METHOD</th><th>AMOUNT PAID</th><th>CHANGE</th><th>STATUS</th><th>ACTIONS</th>
      </tr></thead><tbody>{sales.data?.map((sale) => <tr key={sale.id}>
        <td className="sku-cell">{sale.receiptNumber}<small>#{sale.id}</small></td>
        <td>{new Date(sale.createdAt).toLocaleString("en-KE")}</td>{canViewAll && <td>{sale.branch}</td>}
        <td>{sale.cashier}</td><td>{sale.customer ?? "Walk-in"}</td><td>{sale.itemCount}</td>
        <td>{money(sale.subtotal)}</td><td>{money(sale.discount)}</td><td>{money(sale.tax)}</td>
        <td className="price-cell">{money(sale.total)}</td><td>{sale.paymentMethod?.replaceAll(",", " / ") ?? "—"}</td>
        <td>{money(sale.amountPaid)}</td><td>{money(sale.changeDue)}</td><td><span className={`product-status ${sale.status !== "completed" ? "status-low" : ""}`}><i /> {sale.status.toUpperCase()}</span></td>
        <td className="row-actions">
          {canViewDetails && <button className="small-action" onClick={() => { setDetailSelected(sale.id); setError(""); }}>Details</button>}
          {canReprint && <button className="small-action" onClick={() => { setReceiptSelected(sale.id); setError(""); }}>Receipt</button>}
          {canRefund && canViewDetails && sale.status === "completed" && <button className="small-action" onClick={() => { setRefundSelected(sale.id); setError(""); }}>Return</button>}
          {canCancel && sale.status === "pending" && <button className="small-action reject-action" disabled={cancel.isPending} onClick={() => cancelTransaction(sale.id)}>Cancel transaction</button>}
        </td>
      </tr>)}</tbody></table>
        {sales.isPending && <LoadingRows />}
        {!sales.isPending && !sales.data?.length && <EmptyState title="No transactions found" detail="Adjust the search or filters to find another transaction." />}
      </div>
    </section>
    {canRefund && <section className="panel operation-table-panel"><div className="panel-heading"><div><div className="eyebrow">CASH REFUNDS</div><h2>Recent returns</h2></div></div>
      <div className="product-table-wrap"><table className="product-table"><thead><tr><th>REFUND</th><th>RECEIPT</th><th>REASON</th><th>PROCESSED BY</th><th>DATE</th><th>AMOUNT</th></tr></thead><tbody>{refunds.data?.map((refund) => <tr key={refund.id}><td className="sku-cell">{refund.refundNumber}</td><td>{refund.receiptNumber}</td><td>{refund.reason}</td><td>{refund.createdBy}</td><td>{new Date(refund.createdAt).toLocaleString("en-KE")}</td><td className="price-cell">{money(refund.total)}</td></tr>)}</tbody></table>{!refunds.isPending && !refunds.data?.length && <EmptyState title="No returns recorded" detail="Processed cash refunds will appear here." />}</div>
    </section>}
    {receiptSelected !== null && receiptQuery.data && <ReceiptDialog receipt={receiptQuery.data} width={receiptWidth} onWidthChange={setReceiptWidth} onClose={() => setReceiptSelected(null)} allowPrinting={canReprint} />}
    {receiptSelected !== null && receiptQuery.isError && <ErrorBanner message={getErrorMessage(receiptQuery.error)} onRetry={() => void receiptQuery.refetch()} />}
  </section>;
}
