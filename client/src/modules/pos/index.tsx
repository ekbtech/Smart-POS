import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Boxes, Search, ShieldCheck, ShoppingCart, X, Banknote, ReceiptText, Pause, Printer, QrCode, RefreshCw, Smartphone, Trash2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useEffect } from "react";
import { Link } from "react-router-dom";
import axios from "axios";
import type { KeyboardEvent } from "react";
import { api, getErrorMessage, type Product, type User } from "../../api";
import {
  discoverReceiptPrinterStatus,
  getReceiptPrinterSettings,
  print80mmReceipt,
  saveReceiptPrinter,
  type SaleReceipt,
} from "../../thermal-printer";
import { createUuid } from "../../uuid";
import { listOfflineSales, removeOfflineSale, saveOfflineSale, updateOfflineSale, type OfflineSaleRecord } from "../../offline";
import { SpreadsheetGrid } from "../../SpreadsheetGrid";
import { EmptyState, ErrorBanner, LoadingRows, MetricCard, ReceiptDialog, money } from "../../shared";

const cents = (value: string) => Math.round(Number(value) * 100);

const fromCents = (value: number) => `${Math.floor(value / 100)}.${String(value % 100).padStart(2, "0")}`;

type PosCartLine = { lineId: number; product: Product; quantity: number };

type PosCustomer = { id: number; name: string; phone: string | null };

type ReceiptPrinterUiStatus = "Connected" | "Disconnected" | "Detecting" | "Ready" | "Error" | "Unavailable";

function getReceiptPrinterUiStatus(printer: {
  status: string;
  isConnected: boolean;
  canPrint: boolean;
} | undefined): ReceiptPrinterUiStatus {
  if (!printer) return "Unavailable";
  if (printer.status === "Ready" || printer.status === "Idle") return "Ready";
  if (printer.status === "Offline") return "Disconnected";
  if (printer.status === "Error" || printer.status === "Paused"
    || printer.status === "Paper Out" || printer.status === "Paper Jam") return "Error";
  if (printer.canPrint && printer.isConnected) return "Connected";
  return "Unavailable";
}

type ReceiptPrintJob = {
  saleId: number;
  receiptNumber: string;
  status: "printing" | "failed" | "submitted" | "skipped";
  error?: string;
};

type BankTransferVerification = {
  id: number; amount: string; status: "pending" | "verified" | "rejected" | "used";
};

type MpesaPayment = {
  id: string;
  status: "created" | "requesting" | "pending" | "verifying" | "paid_pending_confirmation" | "confirming" | "succeeded" | "failed" | "unknown" | "cancelled";
  paymentMethod: "stk_push" | "c2b_direct";
  amount: string;
  description: string;
  accountReference: string | null;
  saleId: number | null;
  receiptNumber: string | null;
  error: string | null;
};

type MpesaPaymentConfiguration = {
  stkPush: { configured: boolean; reason: string | null; requiresWholeShillings: boolean };
  c2b: {
    configured: boolean;
    reason: string | null;
    shortcode: string | null;
    paymentType: "paybill" | "till";
    accountReferenceRequired: boolean;
  };
};

type IncomingMpesaPayment = {
  id: string;
  source: "payment_request" | "unmatched_c2b";
  paymentMethod: "stk_push" | "c2b_direct";
  status: string;
  amount: string;
  phone: string | null;
  accountReference: string | null;
  description: string;
  receiptNumber: string | null;
  saleId: number | null;
  cashier: string | null;
  confirmedBy: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

const aggregateCartItems = (items: PosCartLine[]) => {
  const quantities = new Map<number, number>();
  for (const item of items) quantities.set(item.product.id, (quantities.get(item.product.id) ?? 0) + item.quantity);
  return Array.from(quantities, ([productId, quantity]) => ({ productId, quantity: String(quantity) }));
};

function mpesaStatusLabel(status: string) {
  if (status === "paid_pending_confirmation") return "Awaiting cashier confirmation";
  if (status === "confirming") return "Finalizing sale";
  if (status === "succeeded") return "Confirmed";
  if (status === "unmatched") return "Unmatched incoming payment";
  if (status === "pending") return "Waiting for customer payment";
  if (status === "verifying") return "Verifying with Daraja";
  if (status === "unknown") return "Outcome unknown";
  if (status === "failed" || status === "cancelled") return "Failed";
  return status.replaceAll("_", " ");
}

export function MpesaPaymentsPage({ user }: { user: User }) {
  const queryClient = useQueryClient();
  const isAdmin = user.roles.includes("admin");
  const [filters, setFilters] = useState({
    status: "all",
    from: "",
    to: "",
    search: "",
  });
  const [matchTransactionCode, setMatchTransactionCode] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<{ type: "success" | "error"; message: string } | null>(null);
  const mpesaConfig = useQuery({
    queryKey: ["mpesa-config"],
    queryFn: async () => (await api.get<{ mpesa: MpesaPaymentConfiguration }>("/mpesa/config")).data.mpesa,
    staleTime: 60_000,
  });
  const incomingPayments = useQuery({
    queryKey: ["mpesa-incoming", filters],
    queryFn: async () => (await api.get<{ payments: IncomingMpesaPayment[] }>("/mpesa/incoming-payments", {
      params: {
        ...filters,
        from: filters.from || undefined,
        to: filters.to || undefined,
        search: filters.search.trim(),
      },
    })).data.payments,
    refetchInterval: 15_000,
  });
  const candidates = useQuery({
    queryKey: ["mpesa-match-candidates", matchTransactionCode],
    queryFn: async () => (await api.get<{ candidates: Array<{
      id: string;
      amount: string;
      phone: string;
      accountReference: string | null;
      cashier: string;
      createdAt: string;
    }> }>(`/mpesa/incoming-payments/${encodeURIComponent(matchTransactionCode!)}/candidates`)).data.candidates,
    enabled: Boolean(matchTransactionCode),
  });
  useEffect(() => {
    const apiBaseUrl = (api.defaults.baseURL ?? "/api").replace(/\/+$/, "");
    const source = new EventSource(new URL(`${apiBaseUrl}/mpesa/events`, window.location.href), { withCredentials: true });
    const refresh = () => void queryClient.invalidateQueries({ queryKey: ["mpesa-incoming"] });
    source.addEventListener("mpesa-payment-update", refresh);
    return () => {
      source.removeEventListener("mpesa-payment-update", refresh);
      source.close();
    };
  }, [queryClient]);
  const registerCallbacks = useMutation({
    mutationFn: async () => (await api.post<{ result: { registered: boolean; description: string } }>("/mpesa/c2b/register")).data.result,
    onSuccess: (result) => {
      setActionNotice({ type: "success", message: result.description });
      void mpesaConfig.refetch();
    },
    onError: (error) => setActionNotice({ type: "error", message: getErrorMessage(error) }),
  });
  const confirmPayment = useMutation({
    mutationFn: async (id: string) => (await api.post<{ payment: { status: string; saleId: number } }>(`/mpesa/payments/${id}/confirm`)).data.payment,
    onSuccess: (payment) => {
      setActionNotice({ type: "success", message: `Payment confirmed. Sale #${payment.saleId} is complete.` });
      void queryClient.invalidateQueries({ queryKey: ["mpesa-incoming"] });
    },
    onError: (error) => setActionNotice({ type: "error", message: getErrorMessage(error) }),
  });
  const matchPayment = useMutation({
    mutationFn: async ({ transactionCode, paymentRequestId }: { transactionCode: string; paymentRequestId: string }) =>
      api.post(`/mpesa/incoming-payments/${encodeURIComponent(transactionCode)}/match`, { paymentRequestId }),
    onSuccess: () => {
      setMatchTransactionCode(null);
      setActionNotice({ type: "success", message: "Direct payment matched. A cashier must still confirm it before the sale is finalized." });
      void queryClient.invalidateQueries({ queryKey: ["mpesa-incoming"] });
    },
    onError: (error) => setActionNotice({ type: "error", message: getErrorMessage(error) }),
  });
  const payments = incomingPayments.data ?? [];
  const awaitingConfirmation = payments.filter((payment) => payment.status === "paid_pending_confirmation").length;
  const unmatchedCount = payments.filter((payment) => payment.status === "unmatched").length;
  const confirmedCount = payments.filter((payment) => payment.status === "succeeded").length;
  const c2b = mpesaConfig.data?.c2b;
  return (
    <section className="page-content mpesa-dashboard-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow"><span className="eyebrow-dot" /> PAYMENT OPERATIONS</div>
          <h1>Incoming M-Pesa payments</h1>
          <p>Review Daraja-confirmed payments, safely match direct payments, and finalize sales.</p>
        </div>
        <div className="dashboard-heading-actions">
          <button className="dashboard-refresh" type="button" onClick={() => void incomingPayments.refetch()} disabled={incomingPayments.isFetching}>
            <RefreshCw size={15} className={incomingPayments.isFetching ? "dashboard-refreshing" : ""} />
            <span>{incomingPayments.isFetching ? "Refreshing" : "Refresh"}</span>
          </button>
          <Link to="/pos" className="button button-dark"><ShoppingCart size={17} /> Open POS</Link>
        </div>
      </div>
      {incomingPayments.isError && <ErrorBanner message={getErrorMessage(incomingPayments.error)} onRetry={() => void incomingPayments.refetch()} />}
      {mpesaConfig.isError && <ErrorBanner message={getErrorMessage(mpesaConfig.error)} onRetry={() => void mpesaConfig.refetch()} />}
      {actionNotice && <div className={`mpesa-dashboard-notice ${actionNotice.type}`} role={actionNotice.type === "error" ? "alert" : "status"}>{actionNotice.message}</div>}
      <div className="metric-grid">
        <MetricCard label="AWAITING CONFIRMATION" value={String(awaitingConfirmation)} caption="Provider-verified, not yet finalized" icon={<RefreshCw size={19} />} tone="amber" loading={incomingPayments.isPending} />
        <MetricCard label="UNMATCHED C2B" value={String(unmatchedCount)} caption="Requires a safe sale match" icon={<Search size={19} />} tone="amber" loading={incomingPayments.isPending} />
        <MetricCard label="CONFIRMED SALES" value={String(confirmedCount)} caption="M-Pesa payments finalized" icon={<Banknote size={19} />} tone="green" loading={incomingPayments.isPending} />
      </div>
      {c2b && <section className="panel mpesa-setup-panel">
        <div className="panel-heading">
          <div><div className="eyebrow">DIRECT PAYMENTS</div><h2>{c2b.configured ? `${c2b.paymentType === "paybill" ? "Paybill" : "Till"} configured` : "C2B setup required"}</h2></div>
          {isAdmin && c2b.configured && <button className="button button-dark" type="button" disabled={registerCallbacks.isPending} onClick={() => registerCallbacks.mutate()}>
            {registerCallbacks.isPending ? "Registering…" : "Register C2B callback URLs"}
          </button>}
        </div>
        {c2b.configured
          ? <p>Incoming payments are recorded from the Safaricom confirmation callback. Configure this shortcode in Daraja and register the validation and confirmation URLs before accepting direct payments. {c2b.paymentType === "till" && "Till transactions without a callback reference remain unmatched and need manual review."}</p>
          : <p className="mpesa-config-error">{c2b.reason} Add the C2B server settings, then register callback URLs with Daraja.</p>}
      </section>}
      <section className="panel mpesa-table-panel">
        <div className="panel-heading">
          <div><div className="eyebrow">BRANCH RECONCILIATION</div><h2>Payment activity</h2></div>
        </div>
        <div className="mpesa-payment-filters">
          <label>Status
            <select value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value })}>
              <option value="all">All activity</option>
              <option value="pending">Waiting for payment</option>
              <option value="awaiting_confirmation">Awaiting cashier confirmation</option>
              <option value="unmatched">Unmatched direct payments</option>
              <option value="confirmed">Confirmed</option>
              <option value="failed">Failed</option>
            </select>
          </label>
          <label>From<input type="date" value={filters.from} onChange={(event) => setFilters({ ...filters, from: event.target.value })} /></label>
          <label>To<input type="date" value={filters.to} onChange={(event) => setFilters({ ...filters, to: event.target.value })} /></label>
          <label>Search<input value={filters.search} onChange={(event) => setFilters({ ...filters, search: event.target.value })} placeholder="Phone, reference, receipt" /></label>
        </div>
        {incomingPayments.isPending ? <LoadingRows /> : payments.length ? (
          <div className="operation-table-wrap mpesa-payment-table-wrap">
            <table className="operation-table mpesa-payment-table">
              <thead><tr><th>Received</th><th>Payment</th><th>Amount</th><th>Phone / reference</th><th>Cashier</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>{payments.map((payment) => <tr key={`${payment.source}-${payment.id}`}>
                <td>{new Date(payment.createdAt).toLocaleString("en-KE", { dateStyle: "short", timeStyle: "short" })}</td>
                <td>
                  <strong>{payment.paymentMethod === "stk_push" ? "STK Push" : "Direct C2B"}</strong>
                  <small>{payment.receiptNumber ?? payment.description}</small>
                </td>
                <td><strong>{money(payment.amount)}</strong></td>
                <td><span>{payment.phone ?? "—"}</span><small>{payment.accountReference ?? "No account reference"}</small></td>
                <td>{payment.cashier ?? "Unassigned"}</td>
                <td><span className={`mpesa-status-badge status-${payment.status}`}>{mpesaStatusLabel(payment.status)}</span>
                  {payment.error && <small className="mpesa-row-error">{payment.error}</small>}
                  {payment.confirmedBy && <small>Confirmed by {payment.confirmedBy}</small>}
                  {payment.saleId && <small>Sale #{payment.saleId}</small>}
                </td>
                <td>{payment.status === "paid_pending_confirmation"
                  ? <button className="button button-dark mpesa-row-action" type="button" disabled={confirmPayment.isPending} onClick={() => confirmPayment.mutate(payment.id)}>
                    {confirmPayment.isPending ? "Finalizing…" : "Confirm & finalize"}
                  </button>
                  : payment.source === "unmatched_c2b"
                    ? <button className="button button-dark mpesa-row-action" type="button" onClick={() => setMatchTransactionCode(payment.id)}>Find exact match</button>
                    : payment.saleId
                      ? <Link className="text-link" to="/sales">View sales</Link>
                      : "—"}</td>
              </tr>)}</tbody>
            </table>
          </div>
        ) : <EmptyState title="No M-Pesa activity found" detail="Incoming payments and POS payment requests will appear here." />}
      </section>
      {matchTransactionCode && <div className="pos-confirm-screen" role="dialog" aria-modal="true" aria-labelledby="mpesa-match-title">
        <section className="pos-payment-dialog mpesa-match-dialog">
          <span className="pos-confirm-eyebrow">DIRECT PAYMENT RECONCILIATION</span>
          <h2 id="mpesa-match-title">Match transaction {matchTransactionCode}</h2>
          <p>Only exact amount and phone matches are shown. If the callback includes an account reference, it must also match. If no sale matches, do not force the payment onto another sale.</p>
          {candidates.isPending ? <LoadingRows /> : candidates.isError
            ? <ErrorBanner message={getErrorMessage(candidates.error)} onRetry={() => void candidates.refetch()} />
            : candidates.data?.length
              ? <div className="mpesa-match-candidates">{candidates.data.map((candidate) => <div key={candidate.id} className="mpesa-match-candidate">
                <div><strong>{money(candidate.amount)}</strong><small>{candidate.cashier} · {candidate.phone} · {candidate.accountReference}</small></div>
                <button className="confirm" type="button" disabled={matchPayment.isPending} onClick={() => matchPayment.mutate({ transactionCode: matchTransactionCode, paymentRequestId: candidate.id })}>
                  {matchPayment.isPending ? "Matching…" : "Match sale"}
                </button>
              </div>)}</div>
              : <EmptyState title="No exact pending sale matches" detail="The amount and customer phone must match, along with any account reference supplied by the provider." />}
          <div className="pos-confirm-actions"><button className="cancel" disabled={matchPayment.isPending} onClick={() => setMatchTransactionCode(null)}>Close</button></div>
        </section>
      </div>}
    </section>
  );
}

export function PosEntryPage({ user }: { user: User }) {
  const queryClient = useQueryClient();
  const session = useQuery({
    queryKey: ["pos-session"],
    queryFn: async () => (await api.get<{ cashier: { id: number; name: string; username: string } }>("/pos/session")).data.cashier,
    retry: false,
  });
  useEffect(() => {
    if (axios.isAxiosError(session.error) && session.error.response?.status === 401) {
      void queryClient.resetQueries({ queryKey: ["me"] });
    }
  }, [queryClient, session.error]);
  const logout = useMutation({
    mutationFn: async () => {
      await api.post("/pos/logout");
      await api.post("/auth/logout");
    },
    onSuccess: () => {
      queryClient.clear();
      window.location.assign("/");
    },
  });
  if (session.isPending) {
    return <div className="boot-screen"><div className="brand-mark">s</div><span>Opening your register…</span></div>;
  }
  if (session.isError) return (
    <main className="pos-login-page">
      <section className="pos-login-card" role="alert">
        <div className="pos-login-brand"><span className="brand-mark">s</span><div><strong>Smart POS</strong><small>Register unavailable</small></div></div>
        <h1>Could not open the register</h1>
        <p>{getErrorMessage(session.error)}</p>
        <button className="pos-login-submit" onClick={() => void session.refetch()}>Try again</button>
      </section>
    </main>
  );
  return <PosPage user={user} cashier={session.data} onLogout={() => logout.mutate()} />;
}

export function PosSignOutConfirmation({
  unfinishedItemCount, onConfirm, onCancel,
}: { unfinishedItemCount: number; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="pos-confirm-screen" role="dialog" aria-modal="true">
      <section className="pos-confirm-card">
        <span className="pos-confirm-eyebrow">POS SESSION</span>
        <h2>Sign out of POS?</h2>
        {unfinishedItemCount > 0
          ? <p>Your unfinished sale has {unfinishedItemCount} item(s). It will be cleared when you sign out.</p>
          : <p>This will end your POS session and return you to your authorized workspace.</p>}
        <div className="pos-confirm-actions">
          <button className="confirm" onClick={onConfirm}>Confirm sign out</button>
          <button className="cancel" onClick={onCancel}>Continue POS</button>
        </div>
      </section>
    </div>
  );
}

export function PosPage({ user, cashier, onLogout }: { user: User; cashier: { id: number; name: string; username: string }; onLogout: () => void }) {
  const queryClient = useQueryClient();
  const canSell = user.roles.some((role) => ["admin", "manager", "cashier"].includes(role));
  const canViewTransactionHistory = user.modules?.includes("sales") === true
    && (user.roles.includes("admin")
      || user.modules?.includes("transaction_own") === true
      || user.modules?.includes("transaction_all") === true);
  const canViewTransactionDetails = user.modules?.includes("transaction_details") === true;
  const [posConnectionStatus, setPosConnectionStatus] = useState<"ONLINE" | "OFFLINE" | "SYNCING" | "SYNC FAILED">(
    typeof navigator !== "undefined" && navigator.onLine ? "ONLINE" : "OFFLINE",
  );
  const [presenceHeartbeatFailed, setPresenceHeartbeatFailed] = useState(false);
  const [pendingOfflineCount, setPendingOfflineCount] = useState(0);
  const [search, setSearch] = useState("");
  const [cart, setCart] = useState<PosCartLine[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<PosCustomer | null>(null);
  const [customerSelectOpen, setCustomerSelectOpen] = useState(false);
  const [customerSearch, setCustomerSearch] = useState("");
  const [customerSelectedIndex, setCustomerSelectedIndex] = useState(0);
  const [heldSalesOpen, setHeldSalesOpen] = useState(false);
  const [heldSaleIndex, setHeldSaleIndex] = useState(0);
  const [paymentMethodIndex, setPaymentMethodIndex] = useState(0);
  const [cartSelectedRowIndex, setCartSelectedRowIndex] = useState(-1);
  const [receiptShortcutPending, setReceiptShortcutPending] = useState(false);
  const [saleDiscount, setSaleDiscount] = useState("0.00");
  const [toast, setToast] = useState("");
  const [checkoutError, setCheckoutError] = useState("");
  const [openingCash, setOpeningCash] = useState("0.00");
  const [counterNumber, setCounterNumber] = useState("");
  const [amountPaid, setAmountPaid] = useState("");
  const [receiptWidth, setReceiptWidth] = useState<"58mm" | "80mm">("80mm");
  const [receiptPrinterName, setReceiptPrinterName] = useState(() =>
    typeof window === "undefined" ? "" : window.localStorage.getItem("smartpos.receiptPrinter") ?? "",
  );
  const [receiptPrinterDraft, setReceiptPrinterDraft] = useState("");
  const [receiptPrinterOpen, setReceiptPrinterOpen] = useState(false);
  const [availableReceiptPrinters, setAvailableReceiptPrinters] = useState<string[]>([]);
  const [receiptPrinterLoading, setReceiptPrinterLoading] = useState(false);
  const [receiptPrinterError, setReceiptPrinterError] = useState("");
  const [printerDiscoveryStatus, setPrinterDiscoveryStatus] = useState<ReceiptPrinterUiStatus>("Detecting");
  const receiptPrinterOpenRef = useRef(receiptPrinterOpen);
  const receiptPrinterNameRef = useRef(receiptPrinterName);
  receiptPrinterOpenRef.current = receiptPrinterOpen;
  receiptPrinterNameRef.current = receiptPrinterName;
  const [receiptPrintJobs, setReceiptPrintJobs] = useState<ReceiptPrintJob[]>([]);
  const [transactionHistoryOpen, setTransactionHistoryOpen] = useState(false);
  const [transactionSearch, setTransactionSearch] = useState("");
  const [transactionDate, setTransactionDate] = useState("");
  const [historyReceiptId, setHistoryReceiptId] = useState<number | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<"cash" | "mpesa" | "card" | "bank_transfer" | "split">("cash");
  const [paymentMethodOpen, setPaymentMethodOpen] = useState(false);
  const [cardReference, setCardReference] = useState("");
  const [bankReference, setBankReference] = useState("");
  const [cashAllocation, setCashAllocation] = useState("");
  const [cashConfirmOpen, setCashConfirmOpen] = useState(false);
  const [cardConfirmOpen, setCardConfirmOpen] = useState(false);
  const [bankConfirmOpen, setBankConfirmOpen] = useState(false);
  const [splitConfirmOpen, setSplitConfirmOpen] = useState(false);
  const [mpesaDialogOpen, setMpesaDialogOpen] = useState(false);
  const [mpesaPaymentMethod, setMpesaPaymentMethod] = useState<"stk_push" | "c2b_direct">("stk_push");
  const [mpesaPhone, setMpesaPhone] = useState("");
  const [mpesaDescription, setMpesaDescription] = useState("Retail sale");
  const [mpesaPaymentId, setMpesaPaymentId] = useState<string | null>(null);
  const [mpesaError, setMpesaError] = useState("");
  const [bankVerification, setBankVerification] = useState<{
    id: number; amount: string; status: "pending" | "verified" | "rejected" | "used";
  } | null>(null);
  const [selectedSearchIndex, setSelectedSearchIndex] = useState(0);
  const [shiftCloseOpen, setShiftCloseOpen] = useState(false);
  const [actualCashCounted, setActualCashCounted] = useState("");
  const [closingNotes, setClosingNotes] = useState("");
  const [shiftCloseSuccess, setShiftCloseSuccess] = useState(false);
  const [shiftCloseLogoutError, setShiftCloseLogoutError] = useState("");
  const [shiftCloseLogoutPending, setShiftCloseLogoutPending] = useState(false);
  const [signOutConfirmOpen, setSignOutConfirmOpen] = useState(false);
  const [closeShiftConfirmOpen, setCloseShiftConfirmOpen] = useState(false);
  const [phoneScannerOpen, setPhoneScannerOpen] = useState(false);
  const [phonePairing, setPhonePairing] = useState<{ id: string; qr: string; expiresAt: string } | null>(null);
  const [phonePairingError, setPhonePairingError] = useState("");
  const scannerRef = useRef<HTMLInputElement>(null);
  const saleTableRef = useRef<HTMLDivElement>(null);
  const shiftShortcutRef = useRef({ pressed: false, used: false });
  const altShortcutRef = useRef({ pressed: false, used: false });
  const lastPosActivityRef = useRef(Date.now());
  const lastPresenceSentAtRef = useRef(0);
  const lineIdRef = useRef(0);
  const isAddingProductRef = useRef(false);
  const scanInputRef = useRef({ value: "", lastInputAt: 0, rapidCharacters: 0 });
  const idempotencyRef = useRef<string | null>(null);
  const mpesaIdempotencyRef = useRef<string | null>(null);
  const mpesaSaleHandledRef = useRef<number | null>(null);
  const receiptPrintsInFlightRef = useRef(new Set<number>());
  const receiptPrintsSentRef = useRef(new Set<number>());
  const processedPhoneScansRef = useRef(new Set<string>());
  const phoneScanAcknowledgementsRef = useRef(new Map<string, {
    status: "added" | "unknown" | "rejected" | "error";
    message: string;
    productName?: string;
  }>());
  useEffect(() => {
    window.requestAnimationFrame(() => scannerRef.current?.focus());
  }, []);
  useEffect(() => {
    const markActive = () => { lastPosActivityRef.current = Date.now(); };
    const sendHeartbeat = async () => {
      if (!navigator.onLine) return;
      const active = lastPosActivityRef.current > lastPresenceSentAtRef.current;
      lastPresenceSentAtRef.current = lastPosActivityRef.current;
      try {
        await api.post("/pos/heartbeat", { active });
        setPresenceHeartbeatFailed(false);
      } catch {
        setPresenceHeartbeatFailed(true);
      }
    };
    window.addEventListener("pointerdown", markActive);
    window.addEventListener("keydown", markActive);
    window.addEventListener("touchstart", markActive);
    void sendHeartbeat();
    const interval = window.setInterval(() => void sendHeartbeat(), 20_000);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("pointerdown", markActive);
      window.removeEventListener("keydown", markActive);
      window.removeEventListener("touchstart", markActive);
    };
  }, []);
  useEffect(() => {
    if (!cart.length) return;
    if (saleTableRef.current) saleTableRef.current.scrollTop = saleTableRef.current.scrollHeight;
    scannerRef.current?.focus({ preventScroll: true });
  }, [cart.length]);
  useEffect(() => {
    const refreshOfflineCount = async () => {
      try {
        setPendingOfflineCount((await listOfflineSales()).filter((record) => record.status !== "syncing").length);
      } catch {
        setPendingOfflineCount(0);
      }
    };
    const synchronizeOfflineSales = async () => {
      setPosConnectionStatus("SYNCING");
      let remaining = 0;
      try {
        const records = await listOfflineSales();
        remaining = records.length;
        for (const record of records) {
          const syncingRecord = { ...record, status: "syncing" as const, attempts: record.attempts + 1 };
          await updateOfflineSale(syncingRecord);
          try {
            await api.post("/sync-monitor/offline-sales", record, {
              headers: { "Idempotency-Key": record.offlineId },
            });
            await removeOfflineSale(record.offlineId);
            remaining -= 1;
          } catch (error) {
            const failedRecord = {
              ...record,
              status: "failed" as const,
              attempts: syncingRecord.attempts,
              error: getErrorMessage(error),
            };
            await updateOfflineSale(failedRecord);
          }
        }
        setPendingOfflineCount(remaining);
        setPosConnectionStatus(remaining > 0 ? "SYNC FAILED" : "ONLINE");
      } catch {
        setPosConnectionStatus("SYNC FAILED");
        await refreshOfflineCount();
      }
    };
    const handleOnline = () => void synchronizeOfflineSales();
    const handleOffline = () => setPosConnectionStatus("OFFLINE");
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    void refreshOfflineCount();
    if (navigator.onLine) void synchronizeOfflineSales();
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);
  const activeShift = useQuery({
    queryKey: ["active-shift"],
    queryFn: async () => (await api.get<{ shift: { id: number; openingCash: string; openedAt: string; branchName: string } | null }>("/shifts/active")).data.shift,
  });
  const transactionHistoryFilters = {
    q: transactionSearch.trim(),
    from: transactionDate,
    to: transactionDate,
    status: "completed",
  };
  const transactionHistory = useQuery({
    queryKey: ["sales", transactionHistoryFilters],
    queryFn: async () => (await api.get<{ sales: Array<{
      id: number; receiptNumber: string; subtotal: string; discount: string; tax: string;
      total: string; amountPaid: string; changeDue: string; status: string; createdAt: string;
      cashier: string; paymentMethod: string | null;
    }> }>("/sales", { params: transactionHistoryFilters })).data.sales,
    enabled: canViewTransactionHistory && transactionHistoryOpen,
  });
  const historyReceipt = useQuery({
    queryKey: ["sale-detail", historyReceiptId],
    queryFn: async () => (await api.get<SaleReceipt>(`/sales/${historyReceiptId}`)).data,
    enabled: historyReceiptId !== null && canViewTransactionDetails,
  });
  const mpesaConfigQuery = useQuery({
    queryKey: ["mpesa-config"],
    queryFn: async () => (await api.get<{ mpesa: MpesaPaymentConfiguration }>("/mpesa/config")).data.mpesa,
    staleTime: 60_000,
    retry: false,
  });
  const shiftSummary = useQuery({
    queryKey: ["shift-close-summary"],
    queryFn: async () => (await api.get<{ summary: {
      totalSales: string; cashSales: string; cardSales: string; mobileMoneySales: string;
      otherPaymentSales: string; transactionCount: number;
    } }>("/shifts/close-summary")).data.summary,
    enabled: shiftCloseOpen && Boolean(activeShift.data),
  });
  const closeShiftMutation = useMutation({
    mutationFn: () => api.post("/shifts/close", { actualCash: actualCashCounted, closingNotes }),
    onSuccess: () => { setShiftCloseSuccess(true); setCloseShiftConfirmOpen(false); },
    onError: (error) => setCheckoutError(getErrorMessage(error)),
  });
  const finishClosedShift = async () => {
    setShiftCloseLogoutPending(true);
    setShiftCloseLogoutError("");
    try {
      await api.post("/pos/logout");
      window.location.assign("/");
    } catch (error) {
      setShiftCloseLogoutError(getErrorMessage(error));
      setShiftCloseLogoutPending(false);
    }
  };
  const heldSalesQuery = useQuery({
    queryKey: ["held-sales"],
    queryFn: async () => (await api.get<{ sales: Array<{
      id: number; holdNumber: string; items: Array<{ productId: number; quantity: string }>;
      discount: string; createdAt: string; customerId: number | null;
      customerName: string | null; customerPhone: string | null;
    }> }>("/sales/held")).data.sales,
  });
  const customersQuery = useQuery({
    queryKey: ["pos-customers", customerSearch],
    queryFn: async () => (await api.get<{ customers: PosCustomer[] }>("/customers", {
      params: { search: customerSearch.trim() },
    })).data.customers,
    enabled: customerSelectOpen && user.modules?.includes("customers") === true,
  });
  const holdSaleMutation = useMutation({
    mutationFn: () => api.post("/sales/held", {
      customerId: selectedCustomer?.id ?? null,
      discount: fromCents(discountAmountCents),
      items: aggregateCartItems(cart),
    }),
    onSuccess: () => {
      setCart([]);
      setSelectedCustomer(null);
      setSaleDiscount("0.00");
      setToast("Sale held successfully.");
      void queryClient.invalidateQueries({ queryKey: ["held-sales"] });
    },
    onError: (error) => setCheckoutError(getErrorMessage(error)),
  });
  const openShiftMutation = useMutation({
    mutationFn: async () => (await api.post<{ id: number; openingCash: string }>("/shifts/open", { openingCash, counterNumber })).data,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["active-shift"] }),
    onError: (error) => setCheckoutError(getErrorMessage(error)),
  });
  const productsQuery = useQuery({
    queryKey: ["products", search],
    queryFn: async () => (await api.get<{ products: Product[] }>("/products", { params: { search } })).data.products,
  });
  const createPhonePairing = useMutation({
    mutationFn: async () => {
      if (window.location.protocol !== "https:" || ["localhost", "127.0.0.1"].includes(window.location.hostname)) {
        throw new Error("Open the POS from a trusted HTTPS address reachable by the phone, then create the pairing QR code.");
      }
      const { data } = await api.post<{ id: string; pairToken: string; expiresAt: string }>("/pos/scanner/pairing");
      const scannerOrigin = import.meta.env.VITE_PUBLIC_APP_URL?.trim() || window.location.origin;
      const url = new URL("/mobile-scanner", scannerOrigin);
      if (url.protocol !== "https:") {
        throw new Error("The mobile scanner page must be hosted at an HTTPS address.");
      }
      url.hash = new URLSearchParams({ pair: `${data.id}.${data.pairToken}` }).toString();
      const { default: QRCode } = await import("qrcode");
      const qr = await QRCode.toDataURL(url.toString(), { width: 260, margin: 1, errorCorrectionLevel: "M" });
      return { id: data.id, qr, expiresAt: data.expiresAt };
    },
    onSuccess: (pairing) => {
      processedPhoneScansRef.current.clear();
      phoneScanAcknowledgementsRef.current.clear();
      setPhonePairing(pairing);
      setPhonePairingError("");
    },
    onError: (error) => setPhonePairingError(getErrorMessage(error)),
  });
  const disconnectPhoneScanner = useMutation({
    mutationFn: () => api.delete(`/pos/scanner/pairing/${phonePairing!.id}`),
    onSuccess: () => {
      processedPhoneScansRef.current.clear();
      phoneScanAcknowledgementsRef.current.clear();
      setPhonePairing(null);
      setPhonePairingError("");
      void queryClient.removeQueries({ queryKey: ["phone-scanner"] });
    },
    onError: (error) => setPhonePairingError(getErrorMessage(error)),
  });
  const phoneScannerQuery = useQuery({
    queryKey: ["phone-scanner", phonePairing?.id],
    queryFn: async () => (await api.get<{
      paired: boolean;
      scannerConnected: boolean;
      scans: Array<{ id: string; barcode: string; createdAt: number }>;
    }>(`/pos/scanner/pairing/${phonePairing!.id}/poll`)).data,
    enabled: Boolean(phonePairing),
    refetchInterval: 1200,
    retry: false,
  });
  const requestBankVerification = useMutation({
    mutationFn: async () => (await api.post<{ verification: BankTransferVerification }>("/bank-transfer-verifications", {
      reference: bankReference.trim(),
      amount: fromCents(paymentMethod === "split"
        ? payableCents - Math.round((Number(cashAllocation) || 0) * 100)
        : payableCents),
    })).data.verification,
    onSuccess: (verification) => {
      setBankVerification(verification);
      setCheckoutError("");
    },
    onError: (error) => setCheckoutError(getErrorMessage(error)),
  });
  const checkBankVerification = useMutation({
    mutationFn: async () => (await api.get<{ verification: BankTransferVerification }>("/bank-transfer-verifications/status", { params: { reference: bankReference.trim() } })).data.verification,
    onSuccess: (verification) => {
      setBankVerification(verification);
      setCheckoutError("");
    },
    onError: (error) => setCheckoutError(getErrorMessage(error)),
  });
  const refreshReceiptPrinters = async () => {
    setReceiptPrinterLoading(true);
    setPrinterDiscoveryStatus("Detecting");
    setReceiptPrinterError("");
    try {
      const current = await discoverReceiptPrinterStatus();
      const names = current.printers.filter(({ canPrint }) => canPrint).map(({ name }) => name);
      setAvailableReceiptPrinters(names);
      setReceiptPrinterName(current.selectedPrinterName);
      setReceiptPrinterDraft(current.selectedPrinterName);
      const selected = current.printers.find(({ name }) => name === current.selectedPrinterName);
      setPrinterDiscoveryStatus(getReceiptPrinterUiStatus(selected ?? current.printers.find(({ canPrint }) => canPrint)));
    } catch (error) {
      setPrinterDiscoveryStatus("Error");
      setAvailableReceiptPrinters([]);
      setReceiptPrinterError(getErrorMessage(error));
    } finally {
      setReceiptPrinterLoading(false);
    }
  };
  useEffect(() => {
    let active = true;
    let refreshing = false;
    const refreshPrinterState = async () => {
      if (refreshing) return;
      refreshing = true;
      if (receiptPrinterOpenRef.current) setPrinterDiscoveryStatus("Detecting");
      try {
        const current = await discoverReceiptPrinterStatus();
        if (!active) return;
        setAvailableReceiptPrinters(current.printers.filter(({ canPrint }) => canPrint).map(({ name }) => name));
        const previousSelectedPrinterName = receiptPrinterNameRef.current;
        setReceiptPrinterName(current.selectedPrinterName);
        setReceiptPrinterDraft((draft) => !receiptPrinterOpenRef.current || draft === previousSelectedPrinterName
          ? current.selectedPrinterName
          : draft);
        const selected = current.printers.find(({ name }) => name === current.selectedPrinterName);
        setPrinterDiscoveryStatus(getReceiptPrinterUiStatus(selected ?? current.printers.find(({ canPrint }) => canPrint)));
        setReceiptPrinterError("");
      } catch (error) {
        if (!active) return;
        setPrinterDiscoveryStatus("Error");
        setReceiptPrinterError(getErrorMessage(error));
      } finally {
        refreshing = false;
      }
    };
    void refreshPrinterState();
    const refreshInterval = window.setInterval(() => void refreshPrinterState(), 5_000);
    return () => {
      active = false;
      window.clearInterval(refreshInterval);
    };
  }, []);
  async function runReceiptPrint(saleId: number, receiptNumber: string, force = false): Promise<void> {
    if (receiptPrintsInFlightRef.current.has(saleId) || (!force && receiptPrintsSentRef.current.has(saleId))) return;
    receiptPrintsInFlightRef.current.add(saleId);
    try {
      const printerSettings = await getReceiptPrinterSettings();
      if (!force && !printerSettings.automaticReceiptPrinting) {
        setReceiptPrintJobs((jobs) => [
          { saleId, receiptNumber, status: "skipped" as const },
          ...jobs.filter((job) => job.saleId !== saleId),
        ].slice(0, 5));
        return;
      }
      setReceiptPrintJobs((jobs) => [
        { saleId, receiptNumber, status: "printing" as const },
        ...jobs.filter((job) => job.saleId !== saleId),
      ].slice(0, 5));
      const { data: receipt } = await api.get<SaleReceipt>(`/pos/sales/${saleId}/receipt`);
      const current = await discoverReceiptPrinterStatus();
      const printer = current.selectedPrinterName;
      if (!printer) throw new Error("No receipt printer is available. Install a thermal printer queue or open Printer Management.");
      setReceiptPrinterName(printer);
      const idempotencyKey = force ? `sale:${saleId}:retry:${createUuid()}` : `sale:${saleId}`;
      await print80mmReceipt(receipt, printer, idempotencyKey);
      receiptPrintsSentRef.current.add(saleId);
      setReceiptPrintJobs((jobs) => jobs.map((job) =>
        job.saleId === saleId ? { ...job, status: "submitted", error: undefined } : job));
      setToast(`Sale ${receiptNumber} completed. Print request submitted to ${printer}; confirm the receipt printed.`);
    } catch (error) {
      setReceiptPrintJobs((jobs) => jobs.map((job) =>
        job.saleId === saleId ? { ...job, status: "failed", error: getErrorMessage(error) } : job));
    } finally {
      receiptPrintsInFlightRef.current.delete(saleId);
    }
  }
  const checkout = useMutation({
    mutationFn: async () => {
      if (!idempotencyRef.current) idempotencyRef.current = createUuid();
      const cashAmountCents = Math.round((Number(cashAllocation) || 0) * 100);
      const bankAmountCents = payableCents - cashAmountCents;
      const payments = paymentMethod === "split"
        ? [
          { method: "cash" as const, amount: fromCents(cashAmountCents) },
          { method: "bank_transfer" as const, amount: fromCents(bankAmountCents), providerReference: bankReference.trim() },
        ]
        : [{
          method: paymentMethod,
          amount: fromCents(payableCents),
          ...(paymentMethod === "bank_transfer" ? { providerReference: bankReference.trim() } : {}),
          ...(paymentMethod === "card" ? { providerReference: cardReference.trim() } : {}),
        }];
      const body = {
        customerId: selectedCustomer?.id ?? null,
        items: aggregateCartItems(cart),
        discount: fromCents(discountAmountCents),
        ...(["cash", "split"].includes(paymentMethod) ? { cashReceived: amountPaid } : {}),
        payments,
      };
      try {
        return {
          offlineQueued: false as const,
          sale: (await api.post<{ sale: { id: number; receiptNumber: string; total: string; status: string } }>("/sales", body, {
            headers: { "Idempotency-Key": idempotencyRef.current },
          })).data.sale,
        };
      } catch (error) {
        if (navigator.onLine || paymentMethod !== "cash") throw error;
        const record: OfflineSaleRecord = {
          offlineId: idempotencyRef.current,
          customerId: body.customerId,
          items: body.items,
          discount: body.discount,
          payments: [{ method: "cash", amount: fromCents(payableCents) }],
          cashReceived: amountPaid,
          recordedAt: new Date().toISOString(),
          status: "pending",
          attempts: 0,
        };
        await saveOfflineSale(record);
        return { offlineQueued: true as const, offlineId: record.offlineId };
      }
    },
    onSuccess: (result) => {
      if (result.offlineQueued) {
        setPosConnectionStatus("OFFLINE");
        setPendingOfflineCount((count) => count + 1);
        setToast("Cash sale saved offline. It is queued for server confirmation.");
        setCashConfirmOpen(false);
        setCheckoutError("");
        idempotencyRef.current = null;
        return;
      }
      const sale = result.sale;
      setToast(`Sale ${sale.receiptNumber} completed · Ready for a new sale.`);
      void runReceiptPrint(sale.id, sale.receiptNumber);
      setCart([]);
      setSelectedCustomer(null);
      setSaleDiscount("0.00");
      setAmountPaid("");
      setPaymentMethod("cash");
      setCardReference("");
      setBankReference("");
      setCashAllocation("");
      setBankVerification(null);
      setMpesaPaymentId(null);
      setMpesaPhone("");
      setMpesaDescription("Retail sale");
      setMpesaError("");
      mpesaIdempotencyRef.current = null;
      mpesaSaleHandledRef.current = null;
      setCheckoutError("");
      idempotencyRef.current = null;
      setPaymentMethodOpen(false);
      setCashConfirmOpen(false);
      setCardConfirmOpen(false);
      setBankConfirmOpen(false);
      setSplitConfirmOpen(false);
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      void queryClient.invalidateQueries({ queryKey: ["products"] });
      void queryClient.invalidateQueries({ queryKey: ["sales"] });
      setTransactionHistoryOpen(false);
      window.requestAnimationFrame(() => scannerRef.current?.focus());
    },
    onError: (error) => setCheckoutError(getErrorMessage(error)),
  });
  const requestMpesaPayment = useMutation({
    mutationFn: async () => {
    if (!mpesaIdempotencyRef.current) mpesaIdempotencyRef.current = createUuid();
    return (await api.post<{ payment: MpesaPayment }>("/mpesa/payments", {
      paymentMethod: mpesaPaymentMethod,
      customerId: selectedCustomer?.id ?? null,
      items: aggregateCartItems(cart),
      discount: fromCents(discountAmountCents),
      phone: mpesaPhone.trim(),
      description: mpesaDescription.trim(),
    }, { headers: { "Idempotency-Key": mpesaIdempotencyRef.current } })).data.payment;
    },
    onSuccess: (payment) => {
    setMpesaPaymentId(payment.id);
    setMpesaError("");
    setCheckoutError("");
    },
    onError: (error) => setMpesaError(getErrorMessage(error)),
  });
  const mpesaPaymentQuery = useQuery({
    queryKey: ["mpesa-payment", mpesaPaymentId],
    queryFn: async () => (await api.get<{ payment: MpesaPayment }>(`/mpesa/payments/${mpesaPaymentId}`)).data,
    enabled: Boolean(mpesaPaymentId),
    refetchInterval: (query) => ["succeeded", "failed", "cancelled", "unknown"].includes(query.state.data?.payment.status ?? "")
      ? false
      : query.state.data?.payment.status === "paid_pending_confirmation" ? 7_500 : 2_500,
    retry: false,
  });
  const mpesaStatus = mpesaPaymentQuery.data?.payment.status;
  const activeMpesaConfig = mpesaPaymentMethod === "stk_push"
    ? mpesaConfigQuery.data?.stkPush
    : mpesaConfigQuery.data?.c2b;
  const mpesaPaymentUnresolved = Boolean(mpesaPaymentId)
    && !["succeeded", "failed", "cancelled"].includes(mpesaStatus ?? "");
  const cancelMpesaPayment = useMutation({
    mutationFn: async () => (await api.post(`/mpesa/payments/${mpesaPaymentId}/cancel`)).data,
    onSuccess: () => {
    setMpesaPaymentId(null);
    mpesaIdempotencyRef.current = null;
    setMpesaError("");
    setMpesaDialogOpen(false);
    setPaymentMethod("cash");
    },
    onError: (error) => setMpesaError(getErrorMessage(error)),
  });
  const completeMpesaSale = (saleId: number, receiptNumber = `#${saleId}`) => {
    setToast(`Sale #${saleId} completed · Ready for a new sale.`);
    void runReceiptPrint(saleId, receiptNumber);
    setCart([]);
    setSelectedCustomer(null);
    setSaleDiscount("0.00");
    setAmountPaid("");
    setPaymentMethod("cash");
    setCardReference("");
    setBankReference("");
    setCashAllocation("");
    setBankVerification(null);
    setMpesaDialogOpen(false);
    setMpesaPaymentId(null);
    setMpesaPaymentMethod("stk_push");
    setMpesaPhone("");
    setMpesaDescription("Retail sale");
    setMpesaError("");
    mpesaIdempotencyRef.current = null;
    idempotencyRef.current = null;
    setTransactionHistoryOpen(false);
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    void queryClient.invalidateQueries({ queryKey: ["products"] });
    void queryClient.invalidateQueries({ queryKey: ["sales"] });
    window.requestAnimationFrame(() => scannerRef.current?.focus());
  };
  const confirmMpesaPayment = useMutation({
    mutationFn: async (id: string) => (await api.post<{ payment: { status: string; saleId: number } }>(`/mpesa/payments/${id}/confirm`)).data.payment,
    onSuccess: (payment) => {
      if (payment.saleId && mpesaSaleHandledRef.current !== payment.saleId) {
        mpesaSaleHandledRef.current = payment.saleId;
        completeMpesaSale(payment.saleId);
      }
    },
    onError: (error) => setMpesaError(getErrorMessage(error)),
  });
  useEffect(() => {
    const payment = mpesaPaymentQuery.data?.payment;
    if (payment?.status === "succeeded" && payment.saleId && mpesaSaleHandledRef.current !== payment.saleId) {
      mpesaSaleHandledRef.current = payment.saleId;
      completeMpesaSale(payment.saleId, payment.receiptNumber ?? `#${payment.saleId}`);
    }
  }, [mpesaPaymentQuery.data?.payment.status, mpesaPaymentQuery.data?.payment.saleId]);
  const retrieveHeldSaleMutation = useMutation({
    mutationFn: async (id: number) => {
      const { data: catalogue } = await api.get<{ products: Product[] }>("/products");
      const { data } = await api.post<{ sale: {
      items: Array<{ productId: number; quantity: string }>;
      discount: string;
      customerId: number | null;
      customerName: string | null;
      customerPhone: string | null;
      } }>(`/sales/held/${id}/retrieve`);
      return { sale: data.sale, products: catalogue.products };
    },
    onSuccess: ({ sale, products }) => {
      const restored: PosCartLine[] = [];
      for (let index = 0; index < sale.items.length; index += 1) {
        const line = sale.items[index];
        const product = products.find((candidate) => candidate.id === line.productId);
        if (product) restored.push({ lineId: ++lineIdRef.current, product, quantity: Number(line.quantity) });
      }
      setCart(restored);
      setSelectedCustomer(sale.customerId && sale.customerName
        ? { id: sale.customerId, name: sale.customerName, phone: sale.customerPhone }
        : null);
      setSaleDiscount(sale.discount);
      setHeldSalesOpen(false);
      setCartSelectedRowIndex(restored.length ? 0 : -1);
      setToast("Held sale retrieved.");
      void queryClient.invalidateQueries({ queryKey: ["held-sales"] });
    },
    onError: (error) => setCheckoutError(getErrorMessage(error)),
  });
  const canSelectCustomer = user.modules?.includes("customers") === true;
  const openCustomerSelector = () => {
    if (!canSelectCustomer) {
      setCheckoutError("Your role does not have permission to select customers.");
      return;
    }
    setCustomerSearch("");
    setCustomerSelectedIndex(0);
    setCustomerSelectOpen(true);
  };
  const openHeldSales = async () => {
    if (mpesaPaymentUnresolved) return;
    setHeldSaleIndex(0);
    setHeldSalesOpen(true);
    const result = await heldSalesQuery.refetch();
    if (result.isError) setCheckoutError(getErrorMessage(result.error));
    else if (!result.data?.length) setToast("There are no held sales to retrieve.");
  };
  const retrieveHeldSale = (id: number) => {
    if (cart.length) {
      setCheckoutError("Hold or clear the current sale before retrieving a held sale.");
      return;
    }
    if (!retrieveHeldSaleMutation.isPending) retrieveHeldSaleMutation.mutate(id);
  };
  const openLatestReceipt = async () => {
    if (!canViewTransactionHistory || !canViewTransactionDetails) {
      setCheckoutError("Your role does not have permission to view transaction receipts.");
      return;
    }
    setReceiptShortcutPending(true);
    setTransactionHistoryOpen(true);
    try {
      const { data } = await api.get<{ sales: Array<{ id: number }> }>("/sales", {
        params: { status: "completed" },
      });
      if (!data.sales.length) {
        setToast("No completed transaction is available to view.");
        return;
      }
      setHistoryReceiptId(data.sales[0].id);
    } catch (error) {
      setCheckoutError(getErrorMessage(error));
    } finally {
      setReceiptShortcutPending(false);
    }
  };

  const addProduct = (product: Product) => {
    if (mpesaPaymentUnresolved) return false;
    if (Number(product.stock) < 1) {
      setCheckoutError(`${product.name} is out of stock.`);
      return false;
    }
    const quantityInCart = cart.reduce((sum, item) => item.product.id === product.id ? sum + item.quantity : sum, 0);
    if (quantityInCart >= Math.floor(Number(product.stock))) {
      setCheckoutError(`No more stock is available for ${product.name}.`);
      return false;
    }
    setCheckoutError("");
    const existing = cart.find((item) => item.product.id === product.id);
    if (existing) {
      setCartSelectedRowIndex(cart.findIndex((item) => item.product.id === product.id));
      setCart((current) => current.map((item) =>
        item.product.id === product.id ? { ...item, quantity: item.quantity + 1 } : item));
    } else {
      const lineId = ++lineIdRef.current;
      setCartSelectedRowIndex(cart.length);
      setCart((current) => [...current, { lineId, product, quantity: 1 }]);
    }
    return true;
  };
  useEffect(() => {
    if (mpesaPaymentUnresolved) return;
    const pending = (phoneScannerQuery.data?.scans ?? [])
      .filter((scan) => !processedPhoneScansRef.current.has(scan.id)
        || phoneScanAcknowledgementsRef.current.has(scan.id))
      .slice(0, 1);
    if (!phonePairing || !pending.length) return;
    for (const scan of pending) processedPhoneScansRef.current.add(scan.id);
    void (async () => {
      for (const scan of pending) {
        let acknowledgement = phoneScanAcknowledgementsRef.current.get(scan.id);
        if (!acknowledgement) {
          try {
            const { data } = await api.get<{ product: Product | null }>("/pos/scanner/product", {
              params: { barcode: scan.barcode },
            });
            if (!data.product) {
              acknowledgement = { status: "unknown", message: "Product not found in inventory. Contact administrator." };
              setCheckoutError(acknowledgement.message);
            } else if (addProduct(data.product)) {
              const productLabel = [data.product.brand, data.product.packageSize].filter(Boolean).join(" · ");
              const productDetails = `${data.product.name}${productLabel ? ` (${productLabel})` : ""} · ${money(data.product.sellingPrice)} each · ${Number(data.product.stock).toLocaleString("en-KE", { maximumFractionDigits: 3 })} available before sale.`;
              acknowledgement = {
                status: "added",
                message: `${productDetails} Added to the sale.`,
                productName: data.product.name,
              };
              setToast(`${productDetails} Phone scan.`);
            } else {
              acknowledgement = {
                status: "rejected",
                message: `${data.product.name} could not be added. Check available stock on the POS.`,
                productName: data.product.name,
              };
            }
          } catch (error) {
            acknowledgement = { status: "error", message: getErrorMessage(error).slice(0, 200) };
            setCheckoutError(acknowledgement.message);
          }
          phoneScanAcknowledgementsRef.current.set(scan.id, acknowledgement);
        }
        try {
          await api.post(`/pos/scanner/pairing/${phonePairing.id}/ack`, {
            scanId: scan.id,
            ...acknowledgement,
          });
          phoneScanAcknowledgementsRef.current.delete(scan.id);
        } catch (error) {
          setCheckoutError(`Could not confirm the phone scan: ${getErrorMessage(error)}`);
        }
      }
      void queryClient.invalidateQueries({ queryKey: ["phone-scanner", phonePairing.id] });
    })();
  }, [phoneScannerQuery.data, phonePairing, cart, queryClient, mpesaPaymentUnresolved]);
  const scan = async (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!search.trim() && cart.length) {
        focusCartRow(Math.min(cartSelectedRowIndex + 1, cart.length - 1));
        return;
      }
      setSelectedSearchIndex((index) => Math.min(index + 1, Math.min((productsQuery.data?.length ?? 0) - 1, 7)));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!search.trim() && cart.length) {
        focusCartRow(cartSelectedRowIndex < 0 ? cart.length - 1 : Math.max(cartSelectedRowIndex - 1, 0));
        return;
      }
      setSelectedSearchIndex((index) => Math.max(index - 1, 0));
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setSearch("");
      setSelectedSearchIndex(0);
      scannerRef.current?.focus();
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    event.stopPropagation();
    if (isAddingProductRef.current) return;
    const code = search.trim();
    if (!code) {
      scannerRef.current?.focus();
      return;
    }
    isAddingProductRef.current = true;
    try {
      const rapidScan = scanInputRef.current.value === code && scanInputRef.current.rapidCharacters >= 6;
      const barcodeScan = /^(?:\d{8}|\d{12,13})$/.test(code) || rapidScan;
      let match: Product | undefined;
      if (barcodeScan) {
        const { data } = await api.get<{ product: Product | null }>("/pos/scanner/product", { params: { barcode: code } });
        match = data.product ?? undefined;
      } else {
        const { data } = await api.get<{ products: Product[] }>("/products", { params: { search: code } });
        const exact = data.products.find((product) => product.barcode === code || product.sku === code);
        match = exact ?? data.products[selectedSearchIndex] ?? data.products[0];
      }
      if (match) {
        if (addProduct(match)) {
          setSearch("");
          setSelectedSearchIndex(0);
        }
      } else {
        setCheckoutError(barcodeScan
          ? "Product not found in inventory. Contact administrator."
          : `No product found for “${code}”.`);
        setSearch("");
      }
    } catch (error) {
      setCheckoutError(getErrorMessage(error));
    } finally {
      window.requestAnimationFrame(() => {
        scannerRef.current?.focus({ preventScroll: true });
        isAddingProductRef.current = false;
        scanInputRef.current = { value: "", lastInputAt: 0, rapidCharacters: 0 };
      });
    }
  };
  const focusCartRow = (index: number) => {
    if (!cart.length) {
      scannerRef.current?.focus();
      return;
    }
    const rowIndex = Math.max(0, Math.min(index, cart.length - 1));
    setCartSelectedRowIndex(rowIndex);
    const row = saleTableRef.current?.querySelector<HTMLElement>(`[data-row-index="${rowIndex}"]`);
    row?.focus();
    row?.scrollIntoView({ block: "nearest" });
  };
  const adjust = (lineId: number, amount: number) => setCart((current) => current
    .map((item) => item.lineId === lineId
      ? {
        ...item,
        quantity: Math.max(0, Math.min(
          item.quantity + amount,
          Math.floor(Number(item.product.stock)) - current.reduce(
            (sum, other) => other.product.id === item.product.id && other.lineId !== item.lineId ? sum + other.quantity : sum,
            0,
          ),
        )),
      }
      : item)
    .filter((item) => item.quantity > 0));
  const setLineQuantity = (lineId: number, quantity: number) => setCart((current) => current.map((item) => {
    if (item.lineId !== lineId) return item;
    const otherQuantity = current.reduce(
      (sum, other) => other.product.id === item.product.id && other.lineId !== item.lineId ? sum + other.quantity : sum,
      0,
    );
    const maxQuantity = Math.max(1, Math.floor(Number(item.product.stock)) - otherQuantity);
    return { ...item, quantity: Math.max(1, Math.min(Math.floor(quantity), maxQuantity)) };
  }));
  const subtotalCents = useMemo(() => cart.reduce((sum, item) =>
    sum + cents(item.product.sellingPrice) * item.quantity, 0), [cart]);
  const discountAmountCents = Math.min(subtotalCents, Math.max(0, cents(saleDiscount)));
  const taxCents = useMemo(() => {
    const discountFactor = subtotalCents > 0 ? (subtotalCents - discountAmountCents) / subtotalCents : 1;
    return cart.reduce((sum, item) => {
      const gross = cents(item.product.sellingPrice) * item.quantity;
      const taxable = Math.round(gross * discountFactor);
      return sum + Math.round(taxable * Number(item.product.taxRate) / 100);
    }, 0);
  }, [cart, subtotalCents, discountAmountCents]);
  const payableCents = subtotalCents - discountAmountCents + taxCents;
  const lineTotalCents = (item: PosCartLine) => {
    const gross = cents(item.product.sellingPrice) * item.quantity;
    const taxable = subtotalCents > 0
      ? Math.round(gross * (subtotalCents - discountAmountCents) / subtotalCents)
      : gross;
    return taxable + Math.round(taxable * Number(item.product.taxRate) / 100);
  };
  const amountPaidCents = Math.round((Number(amountPaid) || 0) * 100);
  const cashAllocationCents = Math.round((Number(cashAllocation) || 0) * 100);
  const validCashTender = /^\d{1,10}(?:\.\d{1,2})?$/.test(amountPaid.trim());
  const validCashAllocation = /^\d{1,10}(?:\.\d{1,2})?$/.test(cashAllocation.trim());
  const bankAllocationCents = paymentMethod === "split" ? payableCents - cashAllocationCents : payableCents;
  const balanceCents = Math.max(0, payableCents - amountPaidCents);
  const changeCents = Math.max(0, amountPaidCents - payableCents);
  const cashShareBalanceCents = Math.max(0, cashAllocationCents - amountPaidCents);
  const cashShareChangeCents = Math.max(0, amountPaidCents - cashAllocationCents);
  const bankTransferApprovedForAmount = bankVerification?.status === "verified"
    && bankVerification.amount === fromCents(bankAllocationCents);
  const canCompletePayment = paymentMethod === "cash"
    ? validCashTender && amountPaidCents >= payableCents
    : paymentMethod === "card"
      ? Boolean(cardReference.trim())
      : paymentMethod === "split"
        ? validCashAllocation && validCashTender
          && cashAllocationCents > 0 && bankAllocationCents > 0
          && amountPaidCents >= cashAllocationCents
          && Boolean(bankReference.trim())
          && bankTransferApprovedForAmount
        : paymentMethod === "bank_transfer"
          ? Boolean(bankReference.trim()) && bankTransferApprovedForAmount
          : false;
  const completeCheckout = () => {
    if (paymentMethodOpen || checkout.isPending) return;
    if (!canSell) {
      setCheckoutError("Your role cannot complete sales.");
      return;
    }
    if (!cart.length) {
      setCheckoutError("Add at least one product before proceeding to payment.");
      return;
    }
    if (!activeShift.data) {
      setCheckoutError("Open a cashier shift before completing a sale.");
      return;
    }
    if (mpesaPaymentUnresolved) {
      setCheckoutError("Resolve the current M-Pesa payment before starting another checkout.");
      return;
    }
    setCheckoutError("");
    setPaymentMethodOpen(true);
  };
  const submitCheckout = () => {
    if (!canCompletePayment || !cart.length || !activeShift.data || checkout.isPending || mpesaPaymentUnresolved) return;
    checkout.mutate();
  };
  const paymentMethodButtons = () => Array.from(
    document.querySelectorAll<HTMLButtonElement>("#payment-method-options > button"),
  );
  const focusPaymentMethod = (index: number) => {
    const buttons = paymentMethodButtons();
    if (!buttons.length) return;
    const selectedIndex = Math.max(0, Math.min(index, buttons.length - 1));
    setPaymentMethodIndex(selectedIndex);
    buttons[selectedIndex].focus();
    buttons[selectedIndex].scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  const movePaymentMethodHorizontally = (direction: -1 | 1) => {
    const buttons = paymentMethodButtons();
    const current = buttons[paymentMethodIndex];
    if (!current) return;
    const currentRect = current.getBoundingClientRect();
    const currentX = currentRect.left + currentRect.width / 2;
    const currentY = currentRect.top + currentRect.height / 2;
    const candidates = buttons.map((button, index) => {
      const rect = button.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      return { index, x, y: rect.top + rect.height / 2 };
    }).filter((candidate) => direction < 0 ? candidate.x < currentX : candidate.x > currentX);
    const nearest = candidates.sort((left, right) =>
      Math.abs(left.y - currentY) - Math.abs(right.y - currentY)
      || Math.abs(left.x - currentX) - Math.abs(right.x - currentX),
    )[0];
    focusPaymentMethod(nearest?.index ?? paymentMethodIndex + direction);
  };
  useEffect(() => {
    if (!paymentMethodOpen) return;
    window.requestAnimationFrame(() => focusPaymentMethod(paymentMethodIndex));
  }, [paymentMethodOpen]);
  useEffect(() => {
    if (!heldSalesOpen) return;
    window.requestAnimationFrame(() => document.getElementById(`pos-held-sale-${heldSaleIndex}`)?.focus());
  }, [heldSalesOpen, heldSaleIndex, heldSalesQuery.data]);
  const bankTransferControls = <>
    <label className="pos-payment-input"><span>Bank transaction reference</span><input value={bankReference} onChange={(event) => { setBankReference(event.target.value); setBankVerification(null); }} maxLength={100} autoComplete="off" placeholder="Enter bank transfer reference" disabled={mpesaPaymentUnresolved} /></label>
    <div className="bank-verification-amount"><span>Bank transfer portion</span><strong>{money(bankAllocationCents / 100)}</strong></div>
    <div className="bank-verification-actions">
      <button type="button" disabled={!cart.length || !activeShift.data || bankAllocationCents <= 0 || !bankReference.trim() || requestBankVerification.isPending || bankVerification?.status === "pending" || bankVerification?.status === "verified" || mpesaPaymentUnresolved} onClick={() => requestBankVerification.mutate()}>
        {requestBankVerification.isPending ? "Submitting…" : "Request admin verification"}
      </button>
      <button type="button" disabled={!bankReference.trim() || checkBankVerification.isPending} onClick={() => checkBankVerification.mutate()}>
        {checkBankVerification.isPending ? "Checking…" : "Check status"}
      </button>
    </div>
    {bankVerification && <div className={`bank-verification-status status-${bankVerification.status}`} role="status">
      {bankVerification.status === "verified"
        ? `Approved for ${money(bankVerification.amount)}.`
        : bankVerification.status === "pending"
          ? `Waiting for an administrator to verify ${money(bankVerification.amount)}.`
          : `Transfer status: ${bankVerification.status}.`}
      {bankVerification.status === "verified" && bankVerification.amount !== fromCents(bankAllocationCents) && " Payment portion changed; submit a new verification request for the exact amount."}
    </div>}
  </>;
  useEffect(() => {
    const handleKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Shift") {
        shiftShortcutRef.current = { pressed: true, used: false };
        return;
      }
      if (shiftShortcutRef.current.pressed && event.key !== "Shift") {
        shiftShortcutRef.current.used = true;
      }
      if (event.key === "Alt" && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        altShortcutRef.current = { pressed: true, used: false };
        return;
      }
      if (altShortcutRef.current.pressed && event.key !== "Alt") {
        altShortcutRef.current.used = true;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        if (signOutConfirmOpen) setSignOutConfirmOpen(false);
        else if (closeShiftConfirmOpen) setCloseShiftConfirmOpen(false);
        else if (historyReceiptId !== null) setHistoryReceiptId(null);
        else if (receiptPrinterOpen) {
          if (receiptPrinterDraft !== receiptPrinterName
            && !window.confirm("Discard the unsaved receipt printer selection?")) return;
          setReceiptPrinterDraft(receiptPrinterName);
          setReceiptPrinterOpen(false);
        }
        else if (phoneScannerOpen) setPhoneScannerOpen(false);
        else if (heldSalesOpen && !retrieveHeldSaleMutation.isPending) setHeldSalesOpen(false);
        else if (customerSelectOpen) setCustomerSelectOpen(false);
        else if (mpesaDialogOpen) {
          if (mpesaPaymentUnresolved) setMpesaError("This M-Pesa payment is unresolved. Check its status before closing or accepting another payment.");
          else if (!mpesaPaymentId) {
            if ((mpesaPhone || mpesaDescription !== "Retail sale")
              && !window.confirm("Discard the M-Pesa payment details you entered?")) return;
            setMpesaPhone("");
            setMpesaDescription("Retail sale");
            setMpesaDialogOpen(false);
          } else setMpesaDialogOpen(false);
        } else if (cashConfirmOpen || cardConfirmOpen || bankConfirmOpen || splitConfirmOpen) {
          const hasPaymentDraft = cashConfirmOpen ? Boolean(amountPaid)
            : cardConfirmOpen ? Boolean(cardReference)
              : bankConfirmOpen ? Boolean(bankReference || bankVerification)
                : Boolean(cashAllocation || amountPaid || bankReference || bankVerification);
          if (hasPaymentDraft && !window.confirm("Discard the payment details you entered?")) return;
          if (cashConfirmOpen) { setAmountPaid(""); setCashConfirmOpen(false); }
          else if (cardConfirmOpen) { setCardReference(""); setCardConfirmOpen(false); }
          else {
            setBankReference("");
            setCashAllocation("");
            setAmountPaid("");
            setBankVerification(null);
            if (bankConfirmOpen) setBankConfirmOpen(false);
            else setSplitConfirmOpen(false);
          }
        } else if (paymentMethodOpen) setPaymentMethodOpen(false);
        return;
      }
      if (/^F[1-9]$/.test(event.key) && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault();
        if (paymentMethodOpen || cashConfirmOpen || cardConfirmOpen || bankConfirmOpen
          || splitConfirmOpen || mpesaDialogOpen || customerSelectOpen || heldSalesOpen
          || receiptPrinterOpen || phoneScannerOpen || historyReceiptId !== null
          || signOutConfirmOpen || closeShiftConfirmOpen) return;
        if (event.key === "F1") {
          scannerRef.current?.focus();
          scannerRef.current?.select();
          return;
        }
        if (event.key === "F2") {
          setSearch("");
          setSelectedSearchIndex(0);
          scannerRef.current?.focus();
          return;
        }
        if (event.key === "F3") { openCustomerSelector(); return; }
        if (event.key === "F4" || event.key === "F8") { completeCheckout(); return; }
        if (event.key === "F5") {
          void productsQuery.refetch().then((result) => {
            if (result.isError) setCheckoutError(getErrorMessage(result.error));
            else setToast("Product availability refreshed.");
          });
          return;
        }
        if (event.key === "F6") {
          if (!cart.length) setCheckoutError("Add products before holding a sale.");
          else if (!holdSaleMutation.isPending && !mpesaPaymentUnresolved) holdSaleMutation.mutate();
          return;
        }
        if (event.key === "F7") { void openHeldSales(); return; }
        if (event.key === "F9") { void openLatestReceipt(); return; }
      }
      if (event.defaultPrevented) return;
      if (paymentMethodOpen) {
        if (event.key === "ArrowLeft") { event.preventDefault(); movePaymentMethodHorizontally(-1); }
        else if (event.key === "ArrowRight") { event.preventDefault(); movePaymentMethodHorizontally(1); }
        else if (event.key === "PageUp") { event.preventDefault(); focusPaymentMethod(paymentMethodIndex - 1); }
        else if (event.key === "PageDown") { event.preventDefault(); focusPaymentMethod(paymentMethodIndex + 1); }
        else if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          paymentMethodButtons()[paymentMethodIndex]?.click();
        }
        return;
      }
      if (heldSalesOpen) {
        const heldSales = heldSalesQuery.data ?? [];
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          setHeldSaleIndex((index) => Math.max(0, Math.min(
            index + (event.key === "ArrowDown" ? 1 : -1), heldSales.length - 1,
          )));
          return;
        }
        if (event.key === "Enter" && !event.shiftKey && heldSales[heldSaleIndex]) {
          event.preventDefault();
          retrieveHeldSale(heldSales[heldSaleIndex].id);
        }
        return;
      }
      if (customerSelectOpen) {
        const customers = customersQuery.data ?? [];
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          setCustomerSelectedIndex((index) => Math.max(0, Math.min(
            index + (event.key === "ArrowDown" ? 1 : -1), customers.length - 1,
          )));
          return;
        }
        if (event.key === "Enter" && !event.shiftKey && customers[customerSelectedIndex]) {
          event.preventDefault();
          setSelectedCustomer(customers[customerSelectedIndex]);
          setCustomerSelectOpen(false);
          setToast(`Customer ${customers[customerSelectedIndex].name} selected.`);
        }
        return;
      }
      if (cashConfirmOpen || cardConfirmOpen || bankConfirmOpen || splitConfirmOpen) {
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          if (canCompletePayment) submitCheckout();
          else setCheckoutError("Complete the required payment details before confirming.");
        }
        return;
      }
      if (mpesaDialogOpen) {
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          if (mpesaPaymentQuery.data?.payment.status === "paid_pending_confirmation"
            && mpesaPaymentId && !confirmMpesaPayment.isPending) confirmMpesaPayment.mutate(mpesaPaymentId);
          else if (!mpesaPaymentId && activeMpesaConfig?.configured && !mpesaConfigQuery.isLoading
            && /^(?:07[0-9]{8}|2547[0-9]{8})$/.test(mpesaPhone.trim())
            && mpesaDescription.trim() && cart.length && activeShift.data
            && Number.isInteger(payableCents / 100) && !requestMpesaPayment.isPending) {
            requestMpesaPayment.mutate();
          }
        }
        return;
      }
      const target = event.target instanceof HTMLElement ? event.target : null;
      const focusedCartRow = target?.closest<HTMLElement>(".pos-product-row");
      if (focusedCartRow && !(target instanceof HTMLInputElement)) {
        const rowIndex = Number(focusedCartRow.dataset.rowIndex);
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          focusCartRow(rowIndex + (event.key === "ArrowDown" ? 1 : -1));
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          focusedCartRow.querySelector<HTMLInputElement>("input")?.focus();
          return;
        }
      }
    };
    const handleKeyUp = (event: globalThis.KeyboardEvent) => {
      const popupOpen = signOutConfirmOpen || closeShiftConfirmOpen || historyReceiptId !== null
        || receiptPrinterOpen || phoneScannerOpen || heldSalesOpen || customerSelectOpen
        || mpesaDialogOpen || cashConfirmOpen || cardConfirmOpen || bankConfirmOpen
        || splitConfirmOpen || paymentMethodOpen;
      if (event.key === "Shift") {
        const shouldProceed = shiftShortcutRef.current.pressed && !shiftShortcutRef.current.used;
        shiftShortcutRef.current = { pressed: false, used: false };
        if (shouldProceed && !popupOpen) completeCheckout();
      } else if (event.key === "Alt") {
        const shouldOpenReceipt = altShortcutRef.current.pressed && !altShortcutRef.current.used;
        altShortcutRef.current = { pressed: false, used: false };
        if (shouldOpenReceipt && !popupOpen) void openLatestReceipt();
      }
    };
    window.addEventListener("keydown", handleKey);
    window.addEventListener("keyup", handleKeyUp);
    return () => {
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("keyup", handleKeyUp);
    };
  }, [
    activeMpesaConfig?.configured, activeShift.data, amountPaid, bankConfirmOpen, bankReference,
    bankVerification, canCompletePayment, cardConfirmOpen, cardReference, cart.length, cashAllocation,
    cashConfirmOpen, checkout.isPending, closeShiftConfirmOpen, completeCheckout, confirmMpesaPayment,
    customerSearch, customerSelectOpen, customerSelectedIndex, customersQuery.data, heldSaleIndex,
    heldSalesOpen, heldSalesQuery.data, historyReceiptId, holdSaleMutation,
    mpesaConfigQuery.isLoading, mpesaDescription, mpesaDialogOpen, mpesaPaymentId,
    mpesaPaymentQuery.data?.payment.status, mpesaPaymentUnresolved, openCustomerSelector, openHeldSales,
    openLatestReceipt, paymentMethodIndex, paymentMethodOpen, phoneScannerOpen, productsQuery,
    receiptPrinterDraft, receiptPrinterName, receiptPrinterOpen, requestMpesaPayment, retrieveHeldSale, retrieveHeldSaleMutation.isPending,
    selectedCustomer, signOutConfirmOpen, splitConfirmOpen, submitCheckout, user.modules,
    mpesaPhone, payableCents,
  ]);

  if (shiftCloseOpen) {
    return (
      <section className="pos-close-screen">
        <header className="pos-dedicated-header">
          <div className="pos-header-brand"><strong>Smart POS</strong><span>{activeShift.data?.branchName ?? `Branch ${user.branchId}`}</span></div>
          <div className="pos-header-cashier"><span>Cashier</span><strong>{cashier.name}</strong></div>
          <div className="pos-header-shift"><span>Shift</span><strong className={activeShift.data && !shiftCloseSuccess ? "open" : "closed"}>{activeShift.data && !shiftCloseSuccess ? "OPEN" : "CLOSED"}</strong></div>
          {!shiftCloseSuccess && <button className="pos-header-action" onClick={() => setShiftCloseOpen(false)}>Back to POS</button>}
          <button className="pos-header-signout" onClick={() => setSignOutConfirmOpen(true)}>Sign Out</button>
        </header>
        {signOutConfirmOpen && <PosSignOutConfirmation
          unfinishedItemCount={cart.reduce((sum, item) => sum + item.quantity, 0)}
          onConfirm={onLogout}
          onCancel={() => setSignOutConfirmOpen(false)}
        />}
        <main className="pos-close-content">
          <div className="pos-close-title"><span>SHIFT CHANGE</span><h1>{shiftCloseSuccess ? "Shift closed" : "Close cashier shift"}</h1><p>{cashier.name} · {activeShift.data ? `Shift opened ${new Date(activeShift.data.openedAt).toLocaleString("en-KE")}` : "No active shift"}</p></div>
          {shiftCloseSuccess ? <section className="pos-close-success" role="status">
            <div className="pos-close-success-mark">✓</div>
            <h2>Shift closed successfully</h2>
            <p>Your cash count and closing notes have been submitted.</p>
            {shiftCloseLogoutError && <div className="error-banner" role="alert">{shiftCloseLogoutError}</div>}
            <button className="pos-close-confirm" type="button" disabled={shiftCloseLogoutPending} onClick={() => void finishClosedShift()}>
              {shiftCloseLogoutPending ? "Signing out…" : "Continue to sign in"}
            </button>
          </section> : shiftSummary.isPending ? <div className="pos-close-loading">Loading shift totals…</div>
            : shiftSummary.isError ? <ErrorBanner message={getErrorMessage(shiftSummary.error)} onRetry={() => void shiftSummary.refetch()} />
            : shiftSummary.data ? (
            <>
              <div className="pos-close-metrics">
                <div><span>Total sales</span><strong>{money(shiftSummary.data.totalSales)}</strong></div>
                <div><span>Cash sales</span><strong>{money(shiftSummary.data.cashSales)}</strong></div>
                <div><span>M-Pesa sales</span><strong>{money(shiftSummary.data.mobileMoneySales)}</strong></div>
                <div><span>Card sales</span><strong>{money(shiftSummary.data.cardSales)}</strong></div>
                <div><span>Other payment methods</span><strong>{money(shiftSummary.data.otherPaymentSales)}</strong></div>
                <div><span>Transactions</span><strong>{shiftSummary.data.transactionCount}</strong></div>
              </div>
              <div className="pos-close-reconcile">
                <label>Actual cash counted<input inputMode="decimal" value={actualCashCounted} onChange={(event) => setActualCashCounted(event.target.value)} placeholder="0.00" /></label>
                <label>Closing notes<textarea maxLength={1000} value={closingNotes} onChange={(event) => setClosingNotes(event.target.value)} placeholder="Optional notes about this shift" /></label>
              </div>
              <div className="pos-close-actions">
                <button className="pos-close-confirm" disabled={!/^\d{1,10}(\.\d{1,2})?$/.test(actualCashCounted) || closeShiftMutation.isPending} onClick={() => {
                  setCloseShiftConfirmOpen(true);
                }}>{closeShiftMutation.isPending ? "Closing shift…" : "Submit & Close Shift"}</button>
                <button className="pos-close-back" onClick={() => setShiftCloseOpen(false)}>Return to POS</button>
              </div>
              {closeShiftMutation.isError && <div className="error-banner" role="alert">{getErrorMessage(closeShiftMutation.error)}</div>}
            </>
          ) : <div className="pos-close-loading">No open shift is available.</div>}
          {closeShiftConfirmOpen && <div className="pos-confirm-screen pos-close-confirm-dialog" role="dialog" aria-modal="true">
            <section className="pos-confirm-card">
              <span className="pos-confirm-eyebrow">SHIFT CONFIRMATION</span>
              <h2>Close this shift?</h2>
              <p>Your actual cash count and closing notes will be securely recorded. Continue after confirming.</p>
              <div className="pos-confirm-actions">
                <button className="confirm" disabled={closeShiftMutation.isPending} onClick={() => closeShiftMutation.mutate()}>{closeShiftMutation.isPending ? "Recording…" : "Confirm close"}</button>
                <button className="cancel" onClick={() => setCloseShiftConfirmOpen(false)}>Cancel</button>
              </div>
            </section>
          </div>}
        </main>
      </section>
    );
  }

  return (
    <section
      className="pos-page pos-desktop"
      aria-keyshortcuts="F1 F2 F3 F4 F5 F6 F7 F8 F9 Enter Escape"
      title="F1 search · F2 barcode · F3 customer · F4/F8 payment · F5 refresh · F6 hold · F7 retrieve · F9/Alt receipt · Shift payment · Esc close popup"
    >
      <header className="pos-dedicated-header">
        <div className="pos-header-brand"><strong>Smart POS</strong><span>{activeShift.data?.branchName ?? `Branch ${user.branchId}`}</span></div>
        <div className="pos-header-cashier"><span>Cashier</span><strong>{cashier.name}</strong></div>
        <div className="pos-header-time"><span>{new Date().toLocaleDateString("en-KE", { weekday: "short", year: "numeric", month: "short", day: "2-digit" })}</span><strong>{new Date().toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit" })}</strong></div>
        <div className="pos-header-shift"><span>Shift</span><strong className={activeShift.data ? "open" : "closed"}>{activeShift.data ? "OPEN" : "CLOSED"}</strong></div>
        <button className="pos-header-action" onClick={() => setShiftCloseOpen(true)}>Shift Change</button>
        <button className="pos-header-signout" onClick={() => setSignOutConfirmOpen(true)}>Sign Out</button>
      </header>
      {signOutConfirmOpen && <PosSignOutConfirmation
        unfinishedItemCount={cart.reduce((sum, item) => sum + item.quantity, 0)}
        onConfirm={onLogout}
        onCancel={() => setSignOutConfirmOpen(false)}
      />}
      {toast && <div role="status" className="success-banner"><ShieldCheck size={17} /> {toast}<button onClick={() => setToast("")} aria-label="Dismiss"><X size={15} /></button></div>}
      {checkoutError && <ErrorBanner message={checkoutError} onRetry={() => setCheckoutError("")} />}
      {activeShift.isError && <ErrorBanner message={getErrorMessage(activeShift.error)} onRetry={() => void activeShift.refetch()} />}
      {receiptShortcutPending && <div className="pos-history-loading" role="status">Loading the latest receipt…</div>}
      {customerSelectOpen && <div className="pos-confirm-screen pos-payment-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="pos-customer-title">
        <section className="pos-payment-dialog">
          <button type="button" className="pos-payment-dialog-close" aria-label="Close customer selection" onClick={() => setCustomerSelectOpen(false)}><X size={18} /></button>
          <span className="pos-confirm-eyebrow">SALE CUSTOMER</span>
          <h2 id="pos-customer-title">Select a customer</h2>
          <label className="pos-modal-input">Search customers
            <input autoFocus value={customerSearch} onChange={(event) => {
              setCustomerSearch(event.target.value);
              setCustomerSelectedIndex(0);
            }} placeholder="Name or phone number" />
          </label>
          {customersQuery.isError && <ErrorBanner message={getErrorMessage(customersQuery.error)} onRetry={() => void customersQuery.refetch()} />}
          <div className="pos-customer-options" role="listbox" aria-label="Customers">
            {customersQuery.data?.map((customer, index) => <button
              type="button"
              key={customer.id}
              id={`pos-customer-option-${index}`}
              className={index === customerSelectedIndex ? "keyboard-selected" : ""}
              role="option"
              aria-selected={index === customerSelectedIndex}
              onFocus={() => setCustomerSelectedIndex(index)}
              onMouseEnter={() => setCustomerSelectedIndex(index)}
              onClick={() => {
                setSelectedCustomer(customer);
                setCustomerSelectOpen(false);
                setToast(`Customer ${customer.name} selected.`);
              }}
            ><strong>{customer.name}</strong><span>{customer.phone ?? "No phone number"}</span></button>)}
            {!customersQuery.isPending && !customersQuery.isError && !customersQuery.data?.length
              && <div className="pos-customer-empty">No customers found. Search by name or phone.</div>}
            {customersQuery.isPending && <div className="pos-customer-empty" role="status">Loading customers…</div>}
          </div>
          <div className="pos-confirm-actions">
            <button type="button" className="cancel" onClick={() => {
              setSelectedCustomer(null);
              setCustomerSelectOpen(false);
            }}>Use walk-in customer</button>
            <button type="button" className="cancel" onClick={() => setCustomerSelectOpen(false)}>Cancel</button>
          </div>
        </section>
      </div>}
      {heldSalesOpen && <div className="pos-confirm-screen pos-payment-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="pos-held-sales-title">
        <section className="pos-payment-dialog">
          <button type="button" className="pos-payment-dialog-close" aria-label="Close held sales" onClick={() => setHeldSalesOpen(false)}><X size={18} /></button>
          <span className="pos-confirm-eyebrow">SAVED TRANSACTIONS</span>
          <h2 id="pos-held-sales-title">Retrieve a held sale</h2>
          <p>Use ↑ / ↓ to select a sale, then press Enter. The current sale must be empty before a held sale can be restored.</p>
          {heldSalesQuery.isError && <ErrorBanner message={getErrorMessage(heldSalesQuery.error)} onRetry={() => void heldSalesQuery.refetch()} />}
          {heldSalesQuery.isPending && <div className="pos-customer-empty" role="status">Loading held sales…</div>}
          <div className="pos-customer-options" role="listbox" aria-label="Held sales">
            {heldSalesQuery.data?.map((sale, index) => <button
              type="button"
              key={sale.id}
              id={`pos-held-sale-${index}`}
              className={index === heldSaleIndex ? "keyboard-selected" : ""}
              role="option"
              aria-selected={index === heldSaleIndex}
              disabled={cart.length > 0 || retrieveHeldSaleMutation.isPending}
              onFocus={() => setHeldSaleIndex(index)}
              onMouseEnter={() => setHeldSaleIndex(index)}
              onClick={() => retrieveHeldSale(sale.id)}
            ><strong>{sale.holdNumber}</strong><span>{sale.customerName ?? "Walk-in"} · {sale.items.length} lines · {new Date(sale.createdAt).toLocaleString("en-KE")}</span></button>)}
            {!heldSalesQuery.isPending && !heldSalesQuery.isError && !heldSalesQuery.data?.length
              && <div className="pos-customer-empty">There are no held sales to retrieve.</div>}
          </div>
          {cart.length > 0 && <p className="pos-modal-hint">Hold or clear the current sale first. This prevents replacing it accidentally.</p>}
          <div className="pos-confirm-actions">
            <button type="button" className="cancel" onClick={() => setHeldSalesOpen(false)}>Close</button>
          </div>
        </section>
      </div>}
      {phoneScannerOpen && <div className="pos-confirm-screen phone-pairing-screen" role="dialog" aria-modal="true" aria-labelledby="phone-pairing-title">
        <section className="phone-pairing-card">
          <button className="phone-pairing-close" aria-label="Close phone scanner pairing" onClick={() => setPhoneScannerOpen(false)}><X size={18} /></button>
          <span className="pos-confirm-eyebrow">WIRELESS PRODUCT ENTRY</span>
          <h2 id="phone-pairing-title">Connect your phone scanner</h2>
          <p>Connect your Android phone over any internet connection by scanning this one-time QR code. Scanned products are added to this cashier’s current sale.</p>
          {phonePairingError && <div className="pos-login-error" role="alert">{phonePairingError}</div>}
          {phonePairing && phoneScannerQuery.data?.paired ? <div className={`phone-pairing-status ${phoneScannerQuery.data.scannerConnected ? "connected" : ""}`}>
            <Smartphone size={19} /><div><strong>{phoneScannerQuery.data.scannerConnected ? "Phone scanner connected" : "Phone paired"}</strong><span>{phoneScannerQuery.data.scannerConnected ? "Ready to receive barcode scans." : "Waiting for the phone scanner to reconnect."}</span></div>
          </div> : phonePairing && Date.now() < Date.parse(phonePairing.expiresAt) ? <img className="phone-pairing-qr" src={phonePairing.qr} alt="One-time pairing QR code for the Android phone scanner" /> : <div className="phone-pairing-placeholder"><QrCode size={28} /><span>{createPhonePairing.isPending ? "Creating secure pairing code…" : "Create a short-lived pairing QR code."}</span></div>}
          {phoneScannerQuery.isError && <div className="pos-login-error" role="alert">{getErrorMessage(phoneScannerQuery.error)}</div>}
          <div className="phone-pairing-actions">
            {phoneScannerQuery.data?.paired && <button className="cancel" disabled={disconnectPhoneScanner.isPending} onClick={() => disconnectPhoneScanner.mutate()}>
              {disconnectPhoneScanner.isPending ? "Disconnecting…" : "Disconnect phone"}
            </button>}
            {!phonePairing || Date.now() >= Date.parse(phonePairing.expiresAt) || phoneScannerQuery.data?.paired
              ? <button className="confirm" disabled={createPhonePairing.isPending} onClick={() => createPhonePairing.mutate()}>
                {createPhonePairing.isPending ? "Creating…" : phoneScannerQuery.data?.paired ? "Pair another phone" : "Create pairing QR"}
              </button>
              : <span>Pairing code expires at {new Date(phonePairing.expiresAt).toLocaleTimeString("en-KE")}.</span>}
            <button className="cancel" onClick={() => setPhoneScannerOpen(false)}>Close</button>
          </div>
          <small className="phone-pairing-security">Secure HTTPS is required for camera access. The QR code is single-use and expires after 90 seconds.</small>
        </section>
      </div>}
      <div className="pos-layout">
        <div className="pos-catalog">
          {productsQuery.isError && <ErrorBanner message={getErrorMessage(productsQuery.error)} onRetry={() => void productsQuery.refetch()} />}
          <div className="pos-sale-table-wrap" ref={saleTableRef}>
            <SpreadsheetGrid tableClassName="pos-sale-table" className="pos-entry-grid">
              <thead><tr><th>No.</th><th>Product code</th><th>Product name</th><th>Qty</th><th>Unit price</th><th>Total</th><th>Action</th></tr></thead>
              <tbody>
                {cart.map(({ lineId, product, quantity }, index) => <tr
                  className={`pos-product-row ${cartSelectedRowIndex === index ? "keyboard-selected" : ""}`}
                  key={lineId}
                  data-row-index={index}
                  aria-selected={cartSelectedRowIndex === index}
                  tabIndex={0}
                  onFocus={() => setCartSelectedRowIndex(index)}
                  onClick={() => setCartSelectedRowIndex(index)}
                >
                  <td>{index + 1}</td><td className="pos-product-code">{product.sku}</td><td className="pos-product-name">{product.name}{(product.brand || product.packageSize) && <small className="pos-product-meta">{[product.brand, product.packageSize].filter(Boolean).join(" · ")}</small>}</td>
                  <td><div className="pos-table-qty"><button disabled={mpesaPaymentUnresolved} onClick={() => adjust(lineId, -1)}>−</button><input disabled={mpesaPaymentUnresolved} value={quantity} onChange={(event) => {
                    const next = Number(event.target.value);
                    if (Number.isFinite(next)) setLineQuantity(lineId, next);
                  }} /><button disabled={mpesaPaymentUnresolved} onClick={() => adjust(lineId, 1)}>+</button></div></td>
                  <td>{money(product.sellingPrice)}</td>
                  <td>{money(lineTotalCents({ lineId, product, quantity }) / 100)}</td>
                  <td><button className="pos-row-remove" disabled={mpesaPaymentUnresolved} onClick={() => setCart((current) => current.filter((item) => item.lineId !== lineId))}><X size={14} /></button></td>
                </tr>)}
                <tr className="pos-search-row">
                  <td className="pos-search-cell" colSpan={7}>
                    <input
                      ref={scannerRef}
                      className="pos-search-input"
                      aria-label={`Product entry row ${cart.length + 1}; scan barcode or search products`}
                      aria-keyshortcuts="F1 F2 Enter ArrowUp ArrowDown"
                      disabled={mpesaPaymentUnresolved}
                      autoComplete="off"
                      autoFocus
                      spellCheck={false}
                      value={search}
                      onKeyDown={scan}
                      onChange={(event) => {
                        const value = event.target.value;
                        const now = performance.now();
                        const previous = scanInputRef.current;
                        const addedCharacters = Math.max(0, value.length - previous.value.length);
                        scanInputRef.current = {
                          value,
                          lastInputAt: now,
                          rapidCharacters: value.startsWith(previous.value) && value.length > previous.value.length
                            && now - previous.lastInputAt <= 40
                            ? previous.rapidCharacters + addedCharacters
                            : addedCharacters,
                        };
                        setSearch(value);
                        setSelectedSearchIndex(0);
                      }}
                    />
                    {search.trim() && <div className="pos-search-results">
                      {(productsQuery.data ?? []).slice(0, 8).map((product, index) => <button key={product.id} className={index === selectedSearchIndex ? "selected" : ""} disabled={mpesaPaymentUnresolved} onMouseEnter={() => setSelectedSearchIndex(index)} onClick={() => {
                        if (addProduct(product)) {
                          setSearch("");
                          setSelectedSearchIndex(0);
                          window.requestAnimationFrame(() => scannerRef.current?.focus({ preventScroll: true }));
                        }
                      }}>
                        <span><strong>{product.name}</strong><small>{product.sku} · {product.category}</small></span>
                        <b>{money(product.sellingPrice)}</b>
                      </button>)}
                      {!productsQuery.isPending && !productsQuery.data?.length && <div className="pos-search-empty">No matching product.</div>}
                    </div>}
                  </td>
                </tr>
              </tbody>
            </SpreadsheetGrid>
          </div>
          <div className="pos-actions">
            <button disabled={mpesaPaymentUnresolved} onClick={() => { setCart([]); setSelectedCustomer(null); setSaleDiscount("0.00"); setAmountPaid(""); setCheckoutError(""); }}><Trash2 size={17} /> Clear</button>
            <button aria-keyshortcuts="F6" onClick={() => { if (cart.length) holdSaleMutation.mutate(); }} disabled={!cart.length || holdSaleMutation.isPending || mpesaPaymentUnresolved}><Pause size={17} /> Hold sale <small>(F6)</small></button>
            <button aria-keyshortcuts="F7" disabled={mpesaPaymentUnresolved} onClick={() => void openHeldSales()}><Printer size={17} /> Retrieve <small>(F7)</small></button>
            <button disabled><Boxes size={17} /> Open drawer</button>
            <button disabled={mpesaPaymentUnresolved} onClick={() => {
              setPhoneScannerOpen(true);
              setPhonePairingError("");
              if (!phonePairing) createPhonePairing.mutate();
            }}><Smartphone size={17} /> Phone scanner</button>
            <button disabled={mpesaPaymentUnresolved} onClick={() => {
              setReceiptPrinterDraft(receiptPrinterName);
              setReceiptPrinterError("");
              setReceiptPrinterOpen(true);
              void refreshReceiptPrinters();
            }}><Printer size={17} /> Receipt printer <small>{receiptPrinterName ? "Set" : "Setup"}</small></button>
            {canViewTransactionHistory && <button
              type="button"
              aria-expanded={transactionHistoryOpen}
              onClick={() => setTransactionHistoryOpen((open) => !open)}
            ><ReceiptText size={17} /> {transactionHistoryOpen ? "Hide history" : "Transaction history"}</button>}
          </div>
          {heldSalesQuery.data?.length ? <div className="pos-held-strip">
            {heldSalesQuery.data.map((sale) => <button key={sale.id} disabled={cart.length > 0 || retrieveHeldSaleMutation.isPending} onClick={() => retrieveHeldSale(sale.id)}>
              <strong>{sale.holdNumber}</strong><span>{sale.customerName ?? `${sale.items.length} lines`}</span><b>Retrieve</b>
            </button>)}
          </div> : null}
        </div>
        <aside className="pos-payment-panel">
          <div className="pos-payment-heading">
            <span>Transaction summary</span>
            <button
              type="button"
              className="pos-customer-select"
              aria-keyshortcuts="F3"
              disabled={!canSelectCustomer || mpesaPaymentUnresolved}
              title={canSelectCustomer ? "Select customer (F3)" : "Customer access is not enabled for your role"}
              onClick={openCustomerSelector}
            >{selectedCustomer?.name ?? "Select customer"} <small>F3</small></button>
            <b>{cart.reduce((sum, item) => sum + item.quantity, 0)} items</b>
          </div>
          <div className="pos-summary-items" aria-label="Products in transaction">
            {!cart.length
              ? <div className="pos-summary-empty">Scan or search for products to begin.</div>
              : cart.map(({ lineId, product, quantity }) => <div className="pos-summary-item" key={lineId}>
                <div className="pos-summary-item-copy">
                  <strong>{product.name}</strong>
                  <span>{quantity} × {money(product.sellingPrice)}</span>
                </div>
                <b>{money(lineTotalCents({ lineId, product, quantity }) / 100)}</b>
              </div>)}
          </div>
          <div className="pos-payment-grid">
            <div><span>Subtotal</span><strong>{money(subtotalCents / 100)}</strong></div>
            <div className="pos-discount-summary"><label htmlFor="sale-discount">Discount</label><input id="sale-discount" type="number" min="0" max={subtotalCents / 100} step="0.01" value={saleDiscount} onChange={(event) => setSaleDiscount(event.target.value)} onBlur={() => setSaleDiscount(fromCents(discountAmountCents))} inputMode="decimal" disabled={mpesaPaymentUnresolved} /></div>
            <div><span>VAT</span><strong>{money(taxCents / 100)}</strong></div>
            <div className="payable"><span>Total payable</span><strong>{money(payableCents / 100)}</strong></div>
          </div>
          <button
            type="button"
            className="pos-proceed-button"
            aria-keyshortcuts="F4 F8"
            disabled={!canSell || !cart.length || checkout.isPending || !activeShift.data || mpesaPaymentUnresolved}
            onClick={completeCheckout}
          >Proceed to Payment <small>F4 / F8</small><span>→</span></button>
          {!canSell ? <div className="checkout-footnote">Your role cannot complete sales.</div>
            : activeShift.isError ? <div className="checkout-footnote">Shift availability could not be checked.</div>
              : activeShift.isPending ? <div className="checkout-footnote">Checking cashier shift…</div>
                : activeShift.data ? <div className="checkout-footnote"><ShieldCheck size={14} /> Stock is updated atomically</div>
                  : <div className="shift-needed"><span>Start a cashier shift.</span><label>Opening cash<input value={openingCash} inputMode="decimal" onChange={(event) => setOpeningCash(event.target.value)} /></label><label>Counter / till<input maxLength={40} value={counterNumber} onChange={(event) => setCounterNumber(event.target.value)} placeholder="Optional" /></label><button className="shift-open-button" onClick={() => openShiftMutation.mutate()}>{openShiftMutation.isPending ? "Opening…" : "Open shift"}</button></div>}
        </aside>
      </div>
      {canViewTransactionHistory && transactionHistoryOpen && <section className="pos-history-panel" aria-labelledby="pos-history-title">
        <div className="pos-history-heading">
          <div><span>RECENT SALES</span><h2 id="pos-history-title">Transaction History</h2></div>
          <div className="pos-history-filters">
            <label><span>Receipt number</span><input
              type="search"
              value={transactionSearch}
              onChange={(event) => setTransactionSearch(event.target.value)}
              placeholder="Search receipt"
              aria-label="Search transaction history by receipt number"
            /></label>
            <label><span>Transaction date</span><input
              type="date"
              value={transactionDate}
              onChange={(event) => setTransactionDate(event.target.value)}
              aria-label="Filter transaction history by date"
            /></label>
          </div>
        </div>
        {transactionHistory.isError && <ErrorBanner
          message={getErrorMessage(transactionHistory.error)}
          onRetry={() => void transactionHistory.refetch()}
        />}
        {historyReceipt.isError && <ErrorBanner
          message={getErrorMessage(historyReceipt.error)}
          onRetry={() => void historyReceipt.refetch()}
        />}
        {historyReceiptId !== null && historyReceipt.isPending && <div className="pos-history-loading" role="status">Loading receipt…</div>}
        <div className="pos-history-table-wrap">
          <table className="pos-history-table">
            <thead><tr><th>RECEIPT</th><th>DATE / TIME</th><th>PAYMENT</th><th>TOTAL</th><th>ACTION</th></tr></thead>
            <tbody>{transactionHistory.data?.map((sale) => <tr key={sale.id}>
              <td><strong>{sale.receiptNumber}</strong></td>
              <td>{new Date(sale.createdAt).toLocaleString("en-KE")}</td>
              <td>{sale.paymentMethod?.replaceAll(",", " / ").replaceAll("_", " ") ?? "—"}</td>
              <td>{money(sale.total)}</td>
              <td>{canViewTransactionDetails && <button
                type="button"
                className="small-action"
                onClick={() => setHistoryReceiptId(sale.id)}
              >View details / receipt</button>}</td>
            </tr>)}</tbody>
          </table>
          {transactionHistory.isPending && <div className="pos-history-loading">Loading transactions…</div>}
          {!transactionHistory.isPending && !transactionHistory.isError && !transactionHistory.data?.length
            && <EmptyState title="No completed transactions" detail="Completed sales for this account will appear here." />}
        </div>
      </section>}
      <footer className="pos-statusbar">
        <span><i /> Ready for new sale...</span>
        <time>{new Date().toLocaleString("en-KE")}</time>
        {presenceHeartbeatFailed && <b className="pos-network-status status-sync-failed">Presence update unavailable</b>}
        <b className={`pos-network-status status-${posConnectionStatus.toLowerCase().replace(" ", "-")}`}>
          ● {posConnectionStatus}{pendingOfflineCount > 0 ? ` · ${pendingOfflineCount} pending` : ""}
        </b>
      </footer>
      {receiptPrintJobs.map((job) => <div
        key={job.saleId}
        className={`receipt-print-banner receipt-print-${job.status}`}
        role={job.status === "failed" ? "alert" : "status"}
        aria-live={job.status === "failed" ? "assertive" : "polite"}
      >
        <span>        {job.status === "printing"
          ? `Sale ${job.receiptNumber} is saved. Sending its receipt to the printer…`
          : job.status === "submitted"
            ? `Receipt ${job.receiptNumber} was submitted to the Windows spooler. Confirm it printed; if not, retry below.`
            : job.status === "skipped"
              ? `Sale ${job.receiptNumber} is saved. Automatic receipt printing is disabled.`
              : `Sale ${job.receiptNumber} is saved, but printing failed: ${job.error}`}</span>
        {(job.status === "failed" || job.status === "skipped" || job.status === "submitted") && <button
          type="button"
          disabled={receiptPrintsInFlightRef.current.has(job.saleId)}
          onClick={() => void runReceiptPrint(job.saleId, job.receiptNumber, true)}
        >{job.status === "failed" || job.status === "submitted" ? "Retry receipt" : "Print receipt"}</button>}
      </div>)}
      {receiptPrinterOpen && <div className="pos-confirm-screen pos-payment-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="receipt-printer-title">
        <section className="pos-payment-dialog receipt-printer-dialog">
          <button type="button" className="pos-payment-dialog-close" aria-label="Close printer settings" onClick={() => setReceiptPrinterOpen(false)}><X size={18} /></button>
          <span className="pos-confirm-eyebrow">LOCAL RECEIPT PRINTER</span>
          <h2 id="receipt-printer-title">Receipt printer settings</h2>
          <p>The local Windows printer agent sends ESC/POS receipts to the selected printer queue. The selected printer is saved on this cashier computer.</p>
          <label className="pos-modal-input">Installed printer
            <select
              value={receiptPrinterDraft}
              onChange={(event) => setReceiptPrinterDraft(event.target.value)}
              disabled={receiptPrinterLoading}
            >
              <option value="">Select a printer</option>
              {receiptPrinterDraft && !availableReceiptPrinters.includes(receiptPrinterDraft)
                && <option value={receiptPrinterDraft} disabled>{receiptPrinterDraft} (Unavailable)</option>}
              {availableReceiptPrinters.map((printer) => <option key={printer} value={printer}>{printer}</option>)}
            </select>
          </label>
          <div className="receipt-printer-connection" role="status">
            {receiptPrinterLoading
              ? "Detecting printers…"
              : availableReceiptPrinters.length
                ? `${printerDiscoveryStatus} · Windows agent · ${availableReceiptPrinters.length} printer(s) detected`
                : window.smartPosDesktop
                  ? `${printerDiscoveryStatus} · No installed printer queue found. Verify the Windows driver.`
                  : `${printerDiscoveryStatus} · Start the local Windows printer agent from Printer Management.`}
          </div>
          {receiptPrinterError && <div className="mpesa-modal-notice" role="alert">{receiptPrinterError}</div>}
          <div className="pos-confirm-actions">
            <button type="button" className="confirm" disabled={!receiptPrinterDraft || receiptPrinterLoading} onClick={() => {
              void saveReceiptPrinter(receiptPrinterDraft).then(() => {
                setReceiptPrinterName(receiptPrinterDraft);
                setReceiptPrinterOpen(false);
              }).catch((error: unknown) => setReceiptPrinterError(getErrorMessage(error)));
            }}>Save printer</button>
            <button type="button" className="cancel" disabled={receiptPrinterLoading} onClick={() => void refreshReceiptPrinters()}>
              {receiptPrinterLoading ? "Checking…" : "Refresh printers"}
            </button>
            <button type="button" className="cancel" onClick={() => setReceiptPrinterOpen(false)}>Cancel</button>
          </div>
        </section>
      </div>}
      {paymentMethodOpen && <div className="pos-confirm-screen pos-payment-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="payment-method-title">
        <section className="pos-payment-dialog">
          <button type="button" className="pos-payment-dialog-close" aria-label="Close payment methods" onClick={() => setPaymentMethodOpen(false)}><X size={18} /></button>
          <span className="pos-confirm-eyebrow">CHECKOUT</span>
          <h2 id="payment-method-title">Select payment method</h2>
          <p>Choose how the customer will pay <strong>{money(payableCents / 100)}</strong>.</p>
          <div className="pos-method-options" id="payment-method-options">
            <button type="button" className={paymentMethodIndex === 0 ? "keyboard-selected" : ""} onFocus={() => setPaymentMethodIndex(0)} onMouseEnter={() => setPaymentMethodIndex(0)} onClick={() => { setPaymentMethod("cash"); setAmountPaid(""); setPaymentMethodOpen(false); setCashConfirmOpen(true); }}>
              <strong>Cash</strong><span>Enter cash received and calculate change</span>
            </button>
            <button type="button" className={paymentMethodIndex === 1 ? "keyboard-selected" : ""} onFocus={() => setPaymentMethodIndex(1)} onMouseEnter={() => setPaymentMethodIndex(1)} onClick={() => { setPaymentMethod("mpesa"); setPaymentMethodOpen(false); setMpesaDialogOpen(true); setMpesaError(""); }}>
              <strong>M-Pesa</strong><span>Request payment and verify with Daraja</span>
            </button>
            <button type="button" className={paymentMethodIndex === 2 ? "keyboard-selected" : ""} onFocus={() => setPaymentMethodIndex(2)} onMouseEnter={() => setPaymentMethodIndex(2)} onClick={() => { setPaymentMethod("card"); setCardReference(""); setPaymentMethodOpen(false); setCardConfirmOpen(true); }}>
              <strong>Card</strong><span>Record the terminal transaction reference</span>
            </button>
            <button type="button" className={paymentMethodIndex === 3 ? "keyboard-selected" : ""} onFocus={() => setPaymentMethodIndex(3)} onMouseEnter={() => setPaymentMethodIndex(3)} onClick={() => { setPaymentMethod("bank_transfer"); setBankVerification(null); setPaymentMethodOpen(false); setBankConfirmOpen(true); }}>
              <strong>Bank transfer</strong><span>Submit the bank reference for approval</span>
            </button>
            <button type="button" className={`pos-method-split ${paymentMethodIndex === 4 ? "keyboard-selected" : ""}`} onFocus={() => setPaymentMethodIndex(4)} onMouseEnter={() => setPaymentMethodIndex(4)} onClick={() => { setPaymentMethod("split"); setPaymentMethodOpen(false); setSplitConfirmOpen(true); }}>
              <strong>Split payment</strong><span>Cash plus administrator-verified bank transfer</span>
            </button>
          </div>
          <div className="pos-payment-dialog-actions">
            <button type="button" className="cancel" onClick={() => setPaymentMethodOpen(false)}>Back to POS</button>
          </div>
        </section>
      </div>}
      {cashConfirmOpen && <div className="pos-confirm-screen cash-confirm-overlay" role="dialog" aria-modal="true" aria-labelledby="cash-confirm-title">
        <section className="pos-confirm-card pos-payment-dialog">
          <span className="pos-confirm-eyebrow">CASH PAYMENT</span>
          <h2 id="cash-confirm-title">Enter cash received</h2>
          <div className="cash-confirm-summary">
            <div><span>Total payable</span><strong>{money(payableCents / 100)}</strong></div>
            <label className="pos-modal-input">Amount received
              <input autoFocus value={amountPaid} onChange={(event) => setAmountPaid(event.target.value)} inputMode="decimal" placeholder="0.00" />
            </label>
            <div className={balanceCents > 0 ? "pos-modal-balance" : ""}>
              <span>{changeCents > 0 ? "Change due" : "Remaining balance"}</span>
              <strong>{money((changeCents > 0 ? changeCents : balanceCents) / 100)}</strong>
            </div>
          </div>
          {balanceCents > 0 && <p className="pos-modal-hint">The amount received is less than the total payable. Receive the remaining balance to complete this sale.</p>}
          {checkoutError && <div className="mpesa-modal-notice" role="alert">{checkoutError}</div>}
          <div className="pos-confirm-actions">
            <button className="confirm" disabled={!canCompletePayment || checkout.isPending} onClick={submitCheckout}>{checkout.isPending ? "Recording…" : "Complete payment"}</button>
            <button className="cancel" disabled={checkout.isPending} onClick={() => setCashConfirmOpen(false)}>Back to POS</button>
          </div>
        </section>
      </div>}
      {cardConfirmOpen && <div className="pos-confirm-screen pos-payment-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="card-payment-title">
        <section className="pos-payment-dialog">
          <span className="pos-confirm-eyebrow">CARD PAYMENT</span>
          <h2 id="card-payment-title">Confirm card payment</h2>
          <div className="cash-confirm-summary">
            <div><span>Total payable</span><strong>{money(payableCents / 100)}</strong></div>
          </div>
          <label className="pos-modal-input">Card transaction / reference number
            <input autoFocus value={cardReference} onChange={(event) => setCardReference(event.target.value)} maxLength={100} autoComplete="off" placeholder="Enter the approved terminal reference" />
          </label>
          <p className="pos-modal-hint">Confirm the payment on the card terminal before completing this sale.</p>
          {checkoutError && <div className="mpesa-modal-notice" role="alert">{checkoutError}</div>}
          <div className="pos-confirm-actions">
            <button className="confirm" disabled={!canCompletePayment || checkout.isPending} onClick={submitCheckout}>{checkout.isPending ? "Recording…" : "Complete payment"}</button>
            <button className="cancel" disabled={checkout.isPending} onClick={() => setCardConfirmOpen(false)}>Back to POS</button>
          </div>
        </section>
      </div>}
      {bankConfirmOpen && <div className="pos-confirm-screen pos-payment-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="bank-payment-title">
        <section className="pos-payment-dialog">
          <span className="pos-confirm-eyebrow">BANK TRANSFER</span>
          <h2 id="bank-payment-title">Confirm bank transfer</h2>
          <div className="cash-confirm-summary">
            <div><span>Total payable</span><strong>{money(payableCents / 100)}</strong></div>
          </div>
          {bankTransferControls}
          <p className="pos-modal-hint">The transfer must be approved before this sale can be completed.</p>
          {checkoutError && <div className="mpesa-modal-notice" role="alert">{checkoutError}</div>}
          <div className="pos-confirm-actions">
            <button className="confirm" disabled={!canCompletePayment || checkout.isPending} onClick={submitCheckout}>{checkout.isPending ? "Recording…" : "Complete payment"}</button>
            <button className="cancel" disabled={checkout.isPending} onClick={() => setBankConfirmOpen(false)}>Back to POS</button>
          </div>
        </section>
      </div>}
      {splitConfirmOpen && <div className="pos-confirm-screen pos-payment-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="split-payment-title">
        <section className="pos-payment-dialog">
          <span className="pos-confirm-eyebrow">SPLIT PAYMENT</span>
          <h2 id="split-payment-title">Cash + bank transfer</h2>
          <div className="cash-confirm-summary">
            <div><span>Total payable</span><strong>{money(payableCents / 100)}</strong></div>
          </div>
          <label className="pos-modal-input">Cash portion
            <input value={cashAllocation} onChange={(event) => { setCashAllocation(event.target.value); setBankVerification(null); }} inputMode="decimal" placeholder="0.00" />
          </label>
          <label className="pos-modal-input">Cash received
            <input value={amountPaid} onChange={(event) => setAmountPaid(event.target.value)} inputMode="decimal" placeholder="0.00" />
          </label>
          <div className="cash-confirm-summary">
            <div><span>{cashShareChangeCents > 0 ? "Cash change due" : "Cash balance"}</span><strong>{money((cashShareChangeCents > 0 ? cashShareChangeCents : cashShareBalanceCents) / 100)}</strong></div>
            <div><span>Bank transfer portion</span><strong>{money(bankAllocationCents / 100)}</strong></div>
          </div>
          {bankTransferControls}
          {checkoutError && <div className="mpesa-modal-notice" role="alert">{checkoutError}</div>}
          <div className="pos-confirm-actions">
            <button className="confirm" disabled={!canCompletePayment || checkout.isPending} onClick={submitCheckout}>{checkout.isPending ? "Recording…" : "Complete payment"}</button>
            <button className="cancel" disabled={checkout.isPending} onClick={() => setSplitConfirmOpen(false)}>Back to POS</button>
          </div>
        </section>
      </div>}
      {mpesaDialogOpen && <div className="pos-confirm-screen mpesa-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="mpesa-payment-title">
        <section className="mpesa-payment-card">
          <button
            type="button"
            className="mpesa-payment-close"
            aria-label="Close M-Pesa payment"
            disabled={mpesaPaymentUnresolved}
            onClick={() => setMpesaDialogOpen(false)}
          ><X size={17} /></button>
          <span className="pos-confirm-eyebrow">M-PESA CHECKOUT</span>
          <h2 id="mpesa-payment-title">Request customer payment</h2>
          <p className="mpesa-payment-intro">{mpesaPaymentMethod === "stk_push"
            ? "The customer will receive an STK Push. The sale stays open until Daraja verifies the payment and a cashier confirms it."
            : "The customer pays directly to your Paybill or Till. The sale stays open until Daraja reports the payment and a cashier confirms it."}</p>
          {!mpesaPaymentId && <div className="pos-method-options mpesa-method-options" role="group" aria-label="M-Pesa payment type">
            <button type="button" className={mpesaPaymentMethod === "stk_push" ? "selected" : ""} onClick={() => setMpesaPaymentMethod("stk_push")}>
              <strong>STK Push</strong><span>Request payment on the customer’s phone</span>
            </button>
            <button type="button" className={mpesaPaymentMethod === "c2b_direct" ? "selected" : ""} disabled={!mpesaConfigQuery.data?.c2b.configured} onClick={() => setMpesaPaymentMethod("c2b_direct")}>
              <strong>Direct PayBill / Till</strong><span>Customer sends payment manually</span>
            </button>
          </div>}
          <label>Customer phone number
            <input
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              pattern="(?:07[0-9]{8}|2547[0-9]{8})"
              placeholder="07XXXXXXXX or 2547XXXXXXXX"
              value={mpesaPhone}
              onChange={(event) => setMpesaPhone(event.target.value)}
              disabled={Boolean(mpesaPaymentId)}
              required
            />
          </label>
          <label>Transaction amount
            <input value={money(payableCents / 100)} readOnly />
          </label>
          <label>Payment description
            <input maxLength={13} value={mpesaDescription} onChange={(event) => setMpesaDescription(event.target.value)} disabled={Boolean(mpesaPaymentId)} />
          </label>
          {mpesaPaymentMethod === "c2b_direct" && mpesaConfigQuery.data?.c2b.configured && <div className="mpesa-modal-notice" role="status">
            <strong>{mpesaConfigQuery.data.c2b.paymentType === "paybill" ? "Paybill" : "Till"} number:</strong> {mpesaConfigQuery.data.c2b.shortcode}.
            {mpesaPaymentId && mpesaConfigQuery.data.c2b.accountReferenceRequired && mpesaPaymentQuery.data?.payment.accountReference && <> Account reference: <strong>{mpesaPaymentQuery.data.payment.accountReference}</strong>.</>}
            {mpesaPaymentId && <span> Ask the customer to pay exactly {money(payableCents / 100)} from {mpesaPhone}.</span>}
          </div>}
          {activeMpesaConfig?.configured === false && <div className="mpesa-modal-notice" role="alert">
            {activeMpesaConfig.reason ?? "Daraja is not configured on the server."} Add the required server-side credentials and reachable HTTPS callback URL.
          </div>}
          {mpesaConfigQuery.isError && <div className="mpesa-modal-notice" role="alert">M-Pesa availability could not be checked. Retry before accepting a payment.</div>}
          {!Number.isInteger(payableCents / 100) && cart.length > 0 && <div className="mpesa-modal-notice" role="alert">
            Daraja M-Pesa payments require whole Kenyan shillings. Use cash or an approved split for totals with cents.
          </div>}
          {mpesaError && <div className="mpesa-modal-notice" role="alert">{mpesaError}</div>}
          {mpesaPaymentQuery.isError && <div className="mpesa-modal-notice" role="alert">Payment status could not be checked. Retry status check before taking another payment.</div>}
          {mpesaPaymentQuery.data?.payment && <div className={`mpesa-payment-status status-${mpesaPaymentQuery.data.payment.status}`} role="status">
            <strong>
              {mpesaPaymentQuery.data.payment.status === "succeeded" ? "Payment successful and verified"
                : mpesaPaymentQuery.data.payment.status === "failed" ? "Payment failed"
                  : mpesaPaymentQuery.data.payment.status === "unknown" ? "Request outcome unknown"
                    : mpesaPaymentQuery.data.payment.status === "verifying" ? "Verifying with Daraja…"
                      : mpesaPaymentQuery.data.payment.status === "paid_pending_confirmation" ? "Payment verified — cashier confirmation required"
                        : mpesaPaymentQuery.data.payment.status === "confirming" ? "Finalizing the sale…"
                          : "Processing"}
            </strong>
            <span>{mpesaPaymentQuery.data.payment.status === "pending"
              ? "Ask the customer to enter their M-Pesa PIN on their phone."
              : mpesaPaymentQuery.data.payment.status === "unknown"
                ? "Do not resend the request. Check the phone and payment status before accepting another method."
                : mpesaPaymentQuery.data.payment.status === "failed"
                  ? mpesaPaymentQuery.data.payment.error ?? "The customer did not complete the payment."
                  : mpesaPaymentQuery.data.payment.status === "verifying"
                    ? "The callback is being checked against Daraja. The sale is not complete yet."
                    : mpesaPaymentQuery.data.payment.status === "paid_pending_confirmation"
                      ? "Daraja has confirmed the payment. Confirm it below to finalize the sale."
                      : mpesaPaymentQuery.data.payment.status === "confirming"
                        ? "The verified payment is being recorded as a sale."
                    : mpesaPaymentQuery.data.payment.status === "succeeded"
                      ? "The payment was confirmed and the sale is complete."
                      : "Waiting for payment confirmation."}</span>
            {mpesaPaymentQuery.data.payment.receiptNumber && <small>M-Pesa code: {mpesaPaymentQuery.data.payment.receiptNumber}</small>}
          </div>}
          <div className="mpesa-payment-actions">
            {!mpesaPaymentId
              ? <button
                className="confirm"
                disabled={
                  !activeMpesaConfig?.configured
                  || mpesaConfigQuery.isLoading
                  || !/^(?:07[0-9]{8}|2547[0-9]{8})$/.test(mpesaPhone.trim())
                  || !mpesaDescription.trim()
                  || !cart.length
                  || !activeShift.data
                  || !Number.isInteger(payableCents / 100)
                  || requestMpesaPayment.isPending
                }
                onClick={() => requestMpesaPayment.mutate()}
              >{requestMpesaPayment.isPending ? "Starting…" : mpesaPaymentMethod === "stk_push" ? "Send STK Push" : "Show payment instructions"}</button>
              : mpesaPaymentQuery.data?.payment.status === "failed"
                ? <>
                  <button className="confirm" onClick={() => {
                    setMpesaPaymentId(null);
                    mpesaIdempotencyRef.current = null;
                    requestMpesaPayment.reset();
                    setMpesaError("");
                  }}>Retry payment</button>
                  <button className="cancel" disabled={cancelMpesaPayment.isPending} onClick={() => cancelMpesaPayment.mutate()}>
                    {cancelMpesaPayment.isPending ? "Cancelling…" : "Cancel request"}
                  </button>
                </>
                : mpesaPaymentQuery.data?.payment.status === "paid_pending_confirmation"
                  ? <button className="confirm" disabled={confirmMpesaPayment.isPending} onClick={() => confirmMpesaPayment.mutate(mpesaPaymentId)}>
                    {confirmMpesaPayment.isPending ? "Finalizing…" : "Confirm payment & complete sale"}
                  </button>
                : mpesaPaymentQuery.data?.payment.status === "succeeded"
                  ? <button className="confirm" onClick={() => {
                    const saleId = mpesaPaymentQuery.data?.payment.saleId;
                    if (saleId) completeMpesaSale(saleId);
                  }}>Continue to POS</button>
                  : <>
                    <button className="cancel" disabled={mpesaPaymentQuery.isFetching} onClick={() => void mpesaPaymentQuery.refetch()}>
                      {mpesaPaymentQuery.isFetching ? "Checking…" : "Check payment status"}
                    </button>
                    {mpesaPaymentMethod === "c2b_direct" && mpesaPaymentQuery.data?.payment.status === "pending" && <button className="cancel" disabled={cancelMpesaPayment.isPending} onClick={() => cancelMpesaPayment.mutate()}>
                      {cancelMpesaPayment.isPending ? "Cancelling…" : "Cancel direct request"}
                    </button>}
                  </>}
            <button className="cancel" disabled={mpesaPaymentUnresolved} onClick={() => setMpesaDialogOpen(false)}>Close</button>
          </div>
        </section>
      </div>}
      {historyReceipt.data && <ReceiptDialog
        receipt={historyReceipt.data}
        width={receiptWidth}
        onWidthChange={setReceiptWidth}
        onClose={() => setHistoryReceiptId(null)}
        allowPrinting={user.modules?.includes("transaction_reprint") === true}
      />}
    </section>
  );
}
