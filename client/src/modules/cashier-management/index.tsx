import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, getErrorMessage, type User } from "../../api";
import { SpreadsheetGrid } from "../../SpreadsheetGrid";
import { RecordModal as RecordEditModal } from "../../RecordModal";
import { AccessDeniedPage, EmptyState, ErrorBanner, LoadingRows, PageHeader, money } from "../../shared";

type ShiftView = "overview" | "open" | "active" | "cash-movements" | "reconciliation" | "history";

type ShiftRecord = {
  id: number; shiftNumber: string; cashierId: number; cashier: string; register: string | null;
  openingCash: string; openingNotes: string | null; openedAt: string; closedAt: string | null;
  status: "open" | "closed"; totalSales: string; transactionCount: number; cashSales: string;
  actualCash: string | null; closingNotes: string | null;
  cashIn?: string; cashOut?: string; cashRefunds?: string; cashExpenses?: string;
  expectedCash?: string; difference?: string | null;
  closedBy?: string | null; reviewedBy?: string | null; reviewedAt?: string | null;
  investigationNotes?: string | null;
};

type ShiftMovement = {
  id: number; type: "deposit" | "withdrawal"; amount: string; reason: string; reference: string | null;
  recordedBy: string; createdAt: string;
};

type ShiftMovementDraft = {
  type: "deposit" | "withdrawal"; amount: string; reason: string; reference: string; enteredAt: string;
};

function localDateTimeValue() {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 16);
}

function emptyShiftMovement(): ShiftMovementDraft {
  return { type: "deposit", amount: "", reason: "", reference: "", enteredAt: new Date().toLocaleString("en-KE") };
}

export function ShiftsPage({ user, view }: { user: User; view: ShiftView }) {
  const query = useQueryClient();
  const isShiftAdmin = user.roles.includes("admin");
  const [openingCash, setOpeningCash] = useState("0.00");
  const [counterNumber, setCounterNumber] = useState("");
  const [openingNotes, setOpeningNotes] = useState("");
  const [openingDateTime, setOpeningDateTime] = useState(localDateTimeValue);
  const [actualCash, setActualCash] = useState("");
  const [closingNotes, setClosingNotes] = useState("");
  const [movementRows, setMovementRows] = useState<ShiftMovementDraft[]>([emptyShiftMovement(), emptyShiftMovement()]);
  const [shiftSearch, setShiftSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [selectedShiftId, setSelectedShiftId] = useState<number | null>(null);
  const [investigationNotes, setInvestigationNotes] = useState("");
  const [savedInvestigationNotes, setSavedInvestigationNotes] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const active = useQuery({
    queryKey: ["active-shift"],
    queryFn: async () => (await api.get<{ shift: {
      id: number; openingCash: string; openedAt: string; counterNumber: string | null; openingNotes: string | null;
    } | null }>("/shifts/active")).data.shift,
  });
  const records = useQuery({
    queryKey: ["shift-records"],
    queryFn: async () => (await api.get<{ shifts: ShiftRecord[]; metrics: {
      activeShifts: number; totalCashSales: string; totalShiftSales: string; cashIn: string;
      cashOut: string; pendingReconciliation: number; closedShifts: number;
    } }>("/shifts/records")).data,
  });
  const closeSummary = useQuery({
    queryKey: ["shift-close-summary"],
    enabled: view === "reconciliation" && Boolean(active.data),
    queryFn: async () => (await api.get<{ summary: {
      totalSales: string; cashSales: string; cardSales: string; mobileMoneySales: string;
      otherPaymentSales: string; transactionCount: number;
      openingCash?: string; refunds?: string; cashIn?: string; cashOut?: string;
      cashExpenses?: string; expectedCash?: string;
    } }>("/shifts/close-summary")).data.summary,
  });
  const detailId = selectedShiftId ?? (view === "cash-movements" ? active.data?.id ?? null : null);
  const shiftDetails = useQuery({
    queryKey: ["shift-record-details", detailId],
    enabled: detailId !== null,
    queryFn: async () => (await api.get<{ shift: ShiftRecord; movements: ShiftMovement[] }>(`/shifts/records/${detailId}`)).data,
  });
  const refresh = () => {
    void query.invalidateQueries({ queryKey: ["active-shift"] });
    void query.invalidateQueries({ queryKey: ["shift-records"] });
    void query.invalidateQueries({ queryKey: ["shift-record-details"] });
    void query.invalidateQueries({ queryKey: ["shift-close-summary"] });
    void query.invalidateQueries({ queryKey: ["dashboard"] });
  };
  const open = useMutation({
    mutationFn: () => api.post("/shifts/open", {
      openingCash, counterNumber, openingNotes, openedAt: new Date(openingDateTime).toISOString(),
    }),
    onSuccess: () => {
      setError(""); setNotice("Cashier shift opened."); setActualCash(""); refresh();
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const saveMovements = useMutation({
    mutationFn: (items: Array<{ type: "deposit" | "withdrawal"; amount: string; description: string; reference?: string }>) =>
      api.post("/shifts/cash-movements/batch", { items }),
    onSuccess: (_response, items) => {
      setMovementRows([emptyShiftMovement(), emptyShiftMovement()]);
      setError(""); setNotice(`${items.length} cash movement${items.length === 1 ? "" : "s"} recorded.`);
      refresh();
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const close = useMutation({
    mutationFn: () => api.post("/shifts/close", { actualCash, closingNotes }),
    onSuccess: () => {
      setNotice("Shift closed successfully.");
      setError(""); setActualCash(""); setClosingNotes(""); refresh();
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const reviewReconciliation = useMutation({
    mutationFn: ({ id, notes }: { id: number; notes: string }) =>
      api.post(`/shifts/records/${id}/review`, { investigationNotes: notes }),
    onSuccess: (_response, variables) => {
      setNotice("Reconciliation review saved.");
      setError("");
      setSavedInvestigationNotes(variables.notes);
      refresh();
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const closeShiftDetails = () => {
    if (reviewReconciliation.isPending) return;
    if (isShiftAdmin && investigationNotes !== savedInvestigationNotes
      && !window.confirm("Discard your unsaved investigation notes?")) return;
    setSelectedShiftId(null);
  };
  const canOperate = user.roles.some((role) => ["admin", "manager", "cashier"].includes(role));
  const metrics = records.data?.metrics;
  const filteredHistory = (records.data?.shifts ?? []).filter((shift) => {
    const matchesSearch = `${shift.shiftNumber} ${shift.cashier} ${shift.register ?? ""}`
      .toLocaleLowerCase().includes(shiftSearch.toLocaleLowerCase());
    const matchesStatus = statusFilter === "all" || shift.status === statusFilter;
    const openedDate = shift.openedAt.slice(0, 10);
    return matchesSearch && matchesStatus && (!fromDate || openedDate >= fromDate) && (!toDate || openedDate <= toDate);
  });
  const pendingMovementTotals = movementRows.reduce((totals, row) => {
    const amountValue = Number(row.amount);
    if (!Number.isFinite(amountValue) || amountValue <= 0) return totals;
    if (row.type === "deposit") totals.cashIn += amountValue;
    else totals.cashOut += amountValue;
    return totals;
  }, { cashIn: 0, cashOut: 0 });
  const actualCashDifference = isShiftAdmin && actualCash.trim() && Number.isFinite(Number(actualCash))
    && closeSummary.data?.expectedCash !== undefined
    ? (Math.round(Number(actualCash) * 100) - Math.round(Number(closeSummary.data.expectedCash) * 100)) / 100
    : null;
  const titles: Record<ShiftView, string> = {
    overview: "Overview", open: "Open Shift", active: "Active Shifts",
    "cash-movements": "Cash Movements", reconciliation: "Reconciliation", history: "Shift History",
  };
  const submitMovementRows = () => {
    const startedRows = movementRows.filter((row) => row.amount.trim() || row.reason.trim() || row.reference.trim());
    if (!startedRows.length) {
      setError("Add at least one cash movement before saving.");
      return;
    }
    if (startedRows.some((row) => !Number.isFinite(Number(row.amount)) || Number(row.amount) <= 0
      || row.reason.trim().length < 3)) {
      setError("Each started row needs a positive amount and a reason of at least three characters.");
      return;
    }
    setError("");
    saveMovements.mutate(startedRows.map((row) => ({
      type: row.type, amount: row.amount.trim(), description: row.reason.trim(),
      ...(row.reference.trim() ? { reference: row.reference.trim() } : {}),
    })));
  };
  const pageHeader = <PageHeader eyebrow="CASH CONTROL" title={titles[view]} detail="Manage till activity, shift records and cash reconciliation." />;

  return <section className="page-content operations-page shifts-page">
    {pageHeader}
    {error && <ErrorBanner message={error} onRetry={() => setError("")} />}
    {active.isError && <ErrorBanner message={getErrorMessage(active.error)} onRetry={() => void active.refetch()} />}
    {records.isError && <ErrorBanner message={getErrorMessage(records.error)} onRetry={() => void records.refetch()} />}
    {view === "reconciliation" && closeSummary.isError && <ErrorBanner message={getErrorMessage(closeSummary.error)} onRetry={() => void closeSummary.refetch()} />}
    {notice && <div role="status" className="success-banner"><span>{notice}</span><button type="button" onClick={() => setNotice("")}>Dismiss</button></div>}

    {view === "overview" && <>
      <section className="shift-metrics">
        <div><span>Active Shifts</span><strong>{metrics?.activeShifts ?? "—"}</strong></div>
        <div><span>Total Cash Sales</span><strong>{metrics ? money(metrics.totalCashSales) : "—"}</strong></div>
        <div><span>Total Shift Sales</span><strong>{metrics ? money(metrics.totalShiftSales) : "—"}</strong></div>
        <div><span>Cash In</span><strong>{metrics ? money(metrics.cashIn) : "—"}</strong></div>
        <div><span>Cash Out</span><strong>{metrics ? money(metrics.cashOut) : "—"}</strong></div>
        <div><span>Pending Reconciliation</span><strong>{metrics?.pendingReconciliation ?? "—"}</strong></div>
        <div><span>Closed Shifts</span><strong>{metrics?.closedShifts ?? "—"}</strong></div>
      </section>
      <section className="panel shift-card">
        <div className="panel-heading"><div><div className="eyebrow">CURRENT REGISTER</div><h2>{active.data ? "Shift in progress" : "No active shift"}</h2></div>
          <span className={`product-status ${active.data ? "" : "status-low"}`}><i />{active.data ? "OPEN" : "CLOSED"}</span></div>
        {active.isPending ? <LoadingRows /> : active.data ? <div className="shift-detail shift-current-summary">
          <div><small>CASHIER</small><strong>{user.name}</strong></div>
          <div><small>REGISTER / TILL</small><strong>{active.data.counterNumber || "Not assigned"}</strong></div>
          <div><small>OPENED</small><strong>{new Date(active.data.openedAt).toLocaleString("en-KE")}</strong></div>
          <div><small>OPENING CASH</small><strong>{money(active.data.openingCash)}</strong></div>
          {active.data.openingNotes && <p>{active.data.openingNotes}</p>}
        </div> : <EmptyState title="No open shift" detail="Start a shift when you are ready to begin cashier operations." />}
      </section>
      <section className="panel operation-table-panel">
        <div className="panel-heading"><div><div className="eyebrow">RECENT ACTIVITY</div><h2>Recent shifts</h2></div></div>
        {records.isPending ? <LoadingRows /> : <div className="product-table-wrap shift-table-wrap">
          <table className="product-table shift-grid"><thead><tr><th>SHIFT NUMBER</th><th>CASHIER</th><th>REGISTER</th><th>OPENING TIME</th><th>TOTAL SALES</th><th>STATUS</th></tr></thead>
            <tbody>{(records.data?.shifts ?? []).slice(0, 6).map((shift) => <tr key={shift.id}>
              <td>{shift.shiftNumber}</td><td>{shift.cashier}</td><td>{shift.register ?? "—"}</td>
              <td>{new Date(shift.openedAt).toLocaleString("en-KE")}</td><td>{money(shift.totalSales)}</td><td>{shift.status.toUpperCase()}</td>
            </tr>)}</tbody>
          </table>
          {!records.data?.shifts.length && <EmptyState title="No shift activity yet" detail="Shift activity will appear here." />}
        </div>}
      </section>
    </>}

    {view === "open" && <section className="panel operation-form-panel shift-open-panel">
      <div className="panel-heading"><div><div className="eyebrow">START OF SHIFT</div><h2>Open a cashier shift</h2></div>
        <span className="pending-pill">Cashier: {user.name}</span></div>
      {active.isPending ? <LoadingRows /> : active.data ? <EmptyState title="A shift is already open"
        detail={`Shift ${active.data.counterNumber ? `at ${active.data.counterNumber}` : ""} opened ${new Date(active.data.openedAt).toLocaleString("en-KE")}. Close it before opening another.`} />
        : canOperate ? <form className="operation-form shift-open-form" onSubmit={(event) => {
          event.preventDefault();
          if (window.confirm("Start this cashier shift with the entered opening cash and register details?")) open.mutate();
        }}>
          <label>Cashier<input value={user.name} readOnly /></label>
          <label>Register / Till<input maxLength={40} value={counterNumber} onChange={(event) => setCounterNumber(event.target.value)} placeholder="Optional register identifier" /></label>
          <label>Opening Date and Time<input required type="datetime-local" value={openingDateTime} onChange={(event) => setOpeningDateTime(event.target.value)} /></label>
          <label>Opening Cash Amount (KES)<input required type="number" min="0" step="0.01" value={openingCash} onChange={(event) => setOpeningCash(event.target.value)} /></label>
          <label className="shift-open-notes">Opening Notes<textarea maxLength={1000} value={openingNotes} onChange={(event) => setOpeningNotes(event.target.value)} placeholder="Optional opening notes" /></label>
          <button className="button button-dark" disabled={open.isPending}>{open.isPending ? "Opening…" : "Start Shift"}</button>
        </form> : <AccessDeniedPage />}
    </section>}

    {view === "active" && <section className="panel operation-table-panel">
      <div className="panel-heading"><div><div className="eyebrow">LIVE DRAWERS</div><h2>Active shifts</h2></div>
        <span className="count-badge">{records.data?.shifts.filter((shift) => shift.status === "open").length ?? 0}</span></div>
      {records.isPending ? <LoadingRows /> : <div className="product-table-wrap shift-table-wrap"><table className="product-table shift-grid">
        <thead><tr><th>SHIFT NUMBER</th><th>CASHIER</th><th>REGISTER</th><th>OPENING TIME</th><th>OPENING CASH</th><th>CASH SALES</th><th>TOTAL SALES</th><th>STATUS</th><th>ACTIONS</th></tr></thead>
        <tbody>{(records.data?.shifts ?? []).filter((shift) => shift.status === "open").map((shift) => <tr key={shift.id}>
          <td>{shift.shiftNumber}</td><td>{shift.cashier}</td><td>{shift.register ?? "—"}</td>
          <td>{new Date(shift.openedAt).toLocaleString("en-KE")}</td><td>{money(shift.openingCash)}</td>
          <td>{money(shift.cashSales)}</td><td>{money(shift.totalSales)}</td><td>OPEN</td>
          <td><button className="small-action" type="button" onClick={() => {
            setSelectedShiftId(shift.id);
            setInvestigationNotes(shift.investigationNotes ?? "");
            setSavedInvestigationNotes(shift.investigationNotes ?? "");
          }}>View details</button></td>
        </tr>)}</tbody>
      </table>{!records.data?.shifts.some((shift) => shift.status === "open") && <EmptyState title="No active shifts" detail="Open cashier shifts will appear here." />}</div>}
      {selectedShiftId !== null && <RecordEditModal
        title={shiftDetails.data?.shift.shiftNumber ?? "Shift details"}
        closeDisabled={reviewReconciliation.isPending}
        onRequestClose={closeShiftDetails}
        actions={<button type="button" className="button button-light" onClick={closeShiftDetails}
          disabled={reviewReconciliation.isPending}>Close</button>}
      >
        <ShiftDetailPanel details={shiftDetails.data} isPending={shiftDetails.isPending} isError={shiftDetails.isError}
          error={shiftDetails.error} onRetry={() => void shiftDetails.refetch()} canReview={isShiftAdmin}
          investigationNotes={investigationNotes} onInvestigationNotesChange={setInvestigationNotes}
          onSaveInvestigation={() => reviewReconciliation.mutate({ id: selectedShiftId, notes: investigationNotes.trim() })}
          isSavingInvestigation={reviewReconciliation.isPending} />
      </RecordEditModal>}
    </section>}

    {view === "cash-movements" && <section className="panel operation-table-panel">
      <div className="panel-heading"><div><div className="eyebrow">DRAWER LEDGER</div><h2>Record cash movements</h2></div>
        {active.data && <span className="pending-pill">{active.data.counterNumber || "Active register"}</span>}</div>
      {active.isPending ? <LoadingRows /> : !active.data ? <EmptyState title="No active shift" detail="Open a cashier shift before recording cash in or cash out." />
        : canOperate && <>
          <p className="operation-note">Active shift for {user.name}. Enter multiple movements and save them together.</p>
          <div className="product-table-wrap spreadsheet-grid-wrap shift-grid-wrap shift-movement-entry-wrap">
            <SpreadsheetGrid className="shift-grid shift-movement-entry-grid" onAddRow={() => {
              if (movementRows.length < 100) setMovementRows((current) => [...current, emptyShiftMovement()]);
            }}><thead><tr><th>ROW</th><th>MOVEMENT TYPE</th><th>AMOUNT (KES)</th><th>REASON</th><th>REFERENCE</th><th>RECORDED BY</th><th>DATE AND TIME</th><th>ACTION</th></tr></thead>
              <tbody>{movementRows.map((row, index) => <tr key={`movement-${index}`}>
                <td>{index + 1}</td>
                <td><select aria-label={`Movement type row ${index + 1}`} value={row.type}
                  onChange={(event) => setMovementRows((current) => current.map((item, currentIndex) =>
                    currentIndex === index ? { ...item, type: event.target.value as "deposit" | "withdrawal" } : item))}>
                  <option value="deposit">Cash In</option><option value="withdrawal">Cash Out</option>
                </select></td>
                <td><input aria-label={`Amount row ${index + 1}`} type="number" min="0.01" step="0.01" value={row.amount}
                  onChange={(event) => setMovementRows((current) => current.map((item, currentIndex) =>
                    currentIndex === index ? { ...item, amount: event.target.value } : item))} /></td>
                <td><input aria-label={`Reason row ${index + 1}`} maxLength={500} value={row.reason}
                  onChange={(event) => setMovementRows((current) => current.map((item, currentIndex) =>
                    currentIndex === index ? { ...item, reason: event.target.value } : item))} /></td>
                <td><input aria-label={`Reference row ${index + 1}`} maxLength={100} value={row.reference}
                  onChange={(event) => setMovementRows((current) => current.map((item, currentIndex) =>
                    currentIndex === index ? { ...item, reference: event.target.value } : item))} /></td>
                <td>{user.name}</td><td>{row.enteredAt}</td>
                <td><button className="small-action reject-action" type="button" disabled={movementRows.length <= 1}
                  onClick={() => setMovementRows((current) => current.filter((_item, currentIndex) => currentIndex !== index))}>Remove</button></td>
              </tr>)}</tbody>
              <tfoot><tr className="shift-grid-total"><th colSpan={2}>Cash In Total</th><th>{money(pendingMovementTotals.cashIn)}</th>
                <th>Cash Out Total</th><th>{money(pendingMovementTotals.cashOut)}</th><th colSpan={3}>Unsaved movement totals</th></tr></tfoot>
            </SpreadsheetGrid>
          </div>
          <div className="shift-grid-actions">
            <button className="button button-light" type="button" onClick={() => setMovementRows((current) => [...current, emptyShiftMovement()])}
              disabled={saveMovements.isPending || movementRows.length >= 100}>Add Row</button>
            <button className="button button-dark" type="button" onClick={submitMovementRows} disabled={saveMovements.isPending}>
              {saveMovements.isPending ? "Saving movements…" : "Save Movements"}
            </button>
          </div>
          <div className="panel-heading shift-ledger-heading"><div><div className="eyebrow">SAVED RECORDS</div><h2>Cash movement history</h2></div></div>
          {shiftDetails.isPending ? <LoadingRows /> : shiftDetails.isError ? <ErrorBanner message={getErrorMessage(shiftDetails.error)} onRetry={() => void shiftDetails.refetch()} />
            : <div className="product-table-wrap shift-grid-wrap"><table className="product-table shift-grid">
              <thead><tr><th>ROW</th><th>MOVEMENT TYPE</th><th>AMOUNT (KES)</th><th>REASON</th><th>REFERENCE</th><th>RECORDED BY</th><th>DATE AND TIME</th></tr></thead>
              <tbody>{(shiftDetails.data?.movements ?? []).map((movement, index) => <tr key={movement.id}>
                <td>{index + 1}</td><td>{movement.type === "deposit" ? "Cash In" : "Cash Out"}</td><td>{money(movement.amount)}</td>
                <td>{movement.reason}</td><td>{movement.reference ?? "—"}</td><td>{movement.recordedBy}</td>
                <td>{new Date(movement.createdAt).toLocaleString("en-KE")}</td>
              </tr>)}</tbody>
            </table>{!shiftDetails.data?.movements.length && <EmptyState title="No cash movements yet" detail="Saved cash movements will be listed here." />}</div>}
        </>}
    </section>}

    {view === "reconciliation" && <section className="panel operation-form-panel shift-reconciliation-panel">
      <div className="panel-heading"><div><div className="eyebrow">CASH COUNT</div><h2>{isShiftAdmin ? "Reconcile and close shift" : "Close your shift"}</h2></div></div>
      {active.isPending ? <LoadingRows /> : !active.data ? <EmptyState title="No active shift" detail="There is no open shift to reconcile." />
        : closeSummary.isPending ? <LoadingRows /> : closeSummary.data && <>
          <div className={`shift-reconciliation-grid${isShiftAdmin ? " admin-shift-reconciliation-grid" : " cashier-shift-closing-grid"}`}>
            {isShiftAdmin ? <>
              <div><span>Opening Cash</span><strong>{money(closeSummary.data.openingCash ?? active.data.openingCash)}</strong></div>
              <div><span>Cash Sales</span><strong>{money(closeSummary.data.cashSales)}</strong></div>
              <div><span>Cash In</span><strong>{money(closeSummary.data.cashIn ?? "0")}</strong></div>
              <div><span>Cash Out</span><strong>{money(closeSummary.data.cashOut ?? "0")}</strong></div>
              <div><span>Cash Refunds</span><strong>{money(closeSummary.data.refunds ?? "0")}</strong></div>
              <div><span>Cash Expenses</span><strong>{money(closeSummary.data.cashExpenses ?? "0")}</strong></div>
              <div><span>Expected Cash</span><strong>{money(closeSummary.data.expectedCash ?? "0")}</strong></div>
            </> : <>
              <div><span>Total Sales</span><strong>{money(closeSummary.data.totalSales)}</strong></div>
              <div><span>Cash Sales</span><strong>{money(closeSummary.data.cashSales)}</strong></div>
              <div><span>M-Pesa Sales</span><strong>{money(closeSummary.data.mobileMoneySales)}</strong></div>
              <div><span>Card Sales</span><strong>{money(closeSummary.data.cardSales)}</strong></div>
              <div><span>Other Payment Methods</span><strong>{money(closeSummary.data.otherPaymentSales)}</strong></div>
              <div><span>Number of Transactions</span><strong>{closeSummary.data.transactionCount}</strong></div>
            </>}
            <label>Actual Cash Counted (KES)<input type="number" min="0" step="0.01" value={actualCash}
              onChange={(event) => setActualCash(event.target.value)} /></label>
            {isShiftAdmin && <div className={actualCashDifference === null ? "" : actualCashDifference === 0 ? "shift-difference-even" : "shift-difference-uneven"}>
              <span>{actualCashDifference === null || actualCashDifference === 0 ? "Cash Difference" : actualCashDifference < 0 ? "Cash Shortage" : "Cash Excess"}</span>
              <strong>{actualCashDifference === null ? "—" : money(Math.abs(actualCashDifference))}</strong>
            </div>}
          </div>
          <label className="shift-closing-notes">Closing Notes<textarea maxLength={1000} value={closingNotes}
            onChange={(event) => setClosingNotes(event.target.value)} placeholder="Optional notes about this shift" /></label>
          {isShiftAdmin && <p className="operation-note">Total shift sales: {money(closeSummary.data.totalSales)}.</p>}
          <button className="button button-dark" type="button" disabled={close.isPending || !actualCash.trim()}
            onClick={() => {
              const confirmation = isShiftAdmin
                ? "Record this cash count and close the current shift?"
                : "Submit your actual cash count and close this shift?";
              if (window.confirm(confirmation)) close.mutate();
            }}>{close.isPending ? "Closing…" : isShiftAdmin ? "Confirm Reconciliation & Close Shift" : "Submit & Close Shift"}</button>
        </>}
    </section>}

    {view === "history" && <section className="panel operation-table-panel">
      <div className="panel-heading"><div><div className="eyebrow">CLOSED AND ACTIVE RECORDS</div><h2>Shift history</h2></div></div>
      <div className="shift-history-filters">
        <label>Search<input value={shiftSearch} onChange={(event) => setShiftSearch(event.target.value)} placeholder="Shift, cashier or register" /></label>
        <label>Status<select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
          <option value="all">All statuses</option><option value="open">Open</option><option value="closed">Closed</option>
        </select></label>
        <label>From<input type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} /></label>
        <label>To<input type="date" value={toDate} onChange={(event) => setToDate(event.target.value)} /></label>
      </div>
      {records.isPending ? <LoadingRows /> : <div className="product-table-wrap shift-table-wrap"><table className="product-table shift-grid">
        <thead><tr><th>SHIFT NUMBER</th><th>CASHIER</th><th>REGISTER</th><th>OPENING TIME</th><th>CLOSING TIME</th><th>OPENING CASH</th><th>TOTAL SALES</th>
          {isShiftAdmin && <th>EXPECTED CASH</th>}<th>ACTUAL CASH</th>{isShiftAdmin && <th>DIFFERENCE</th>}<th>STATUS</th><th>ACTIONS</th></tr></thead>
        <tbody>{filteredHistory.map((shift) => <tr key={shift.id}>
          <td>{shift.shiftNumber}</td><td>{shift.cashier}</td><td>{shift.register ?? "—"}</td>
          <td>{new Date(shift.openedAt).toLocaleString("en-KE")}</td>
          <td>{shift.closedAt ? new Date(shift.closedAt).toLocaleString("en-KE") : "—"}</td>
          <td>{money(shift.openingCash)}</td><td>{money(shift.totalSales)}</td>
          {isShiftAdmin && <td>{shift.expectedCash === undefined ? "—" : money(shift.expectedCash)}</td>}
          <td>{shift.actualCash === null ? "—" : money(shift.actualCash)}</td>
          {isShiftAdmin && <td>{shift.difference == null ? "—" : money(shift.difference)}</td>}<td>{shift.status.toUpperCase()}</td>
          <td><button className="small-action" type="button" onClick={() => {
            setSelectedShiftId(shift.id);
            setInvestigationNotes(shift.investigationNotes ?? "");
            setSavedInvestigationNotes(shift.investigationNotes ?? "");
          }}>View details</button></td>
        </tr>)}</tbody>
      </table>{!filteredHistory.length && <EmptyState title="No shifts match these filters" detail="Change the search or date/status filters." />}</div>}
      {selectedShiftId !== null && <RecordEditModal
        title={shiftDetails.data?.shift.shiftNumber ?? "Shift details"}
        closeDisabled={reviewReconciliation.isPending}
        onRequestClose={closeShiftDetails}
        actions={<button type="button" className="button button-light" onClick={closeShiftDetails}
          disabled={reviewReconciliation.isPending}>Close</button>}
      >
        <ShiftDetailPanel details={shiftDetails.data} isPending={shiftDetails.isPending} isError={shiftDetails.isError}
          error={shiftDetails.error} onRetry={() => void shiftDetails.refetch()} canReview={isShiftAdmin}
          investigationNotes={investigationNotes} onInvestigationNotesChange={setInvestigationNotes}
          onSaveInvestigation={() => reviewReconciliation.mutate({ id: selectedShiftId, notes: investigationNotes.trim() })}
          isSavingInvestigation={reviewReconciliation.isPending} />
      </RecordEditModal>}
    </section>}
  </section>;
}

function ShiftDetailPanel({
  details, isPending, isError, error, onRetry, canReview, investigationNotes,
  onInvestigationNotesChange, onSaveInvestigation, isSavingInvestigation,
}: {
  details?: { shift: ShiftRecord; movements: ShiftMovement[] };
  isPending: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
  canReview: boolean;
  investigationNotes: string;
  onInvestigationNotesChange: (notes: string) => void;
  onSaveInvestigation: () => void;
  isSavingInvestigation: boolean;
}) {
  return <section className="shift-detail-panel">
    <div className="eyebrow">SHIFT DETAILS</div>
    {isPending ? <LoadingRows /> : isError ? <ErrorBanner message={getErrorMessage(error)} onRetry={onRetry} /> : details && <>
      <div className="shift-detail-facts">
        <div><span>Cashier</span><strong>{details.shift.cashier}</strong></div>
        <div><span>Register / Till</span><strong>{details.shift.register ?? "—"}</strong></div>
        <div><span>Opening Cash</span><strong>{money(details.shift.openingCash)}</strong></div>
        <div><span>Opened</span><strong>{new Date(details.shift.openedAt).toLocaleString("en-KE")}</strong></div>
        <div><span>Closed</span><strong>{details.shift.closedAt ? new Date(details.shift.closedAt).toLocaleString("en-KE") : "—"}</strong></div>
        {canReview && <>
          <div><span>Cash Sales</span><strong>{money(details.shift.cashSales)}</strong></div>
          <div><span>Cash In / Out</span><strong>{money(details.shift.cashIn ?? "0")} / {money(details.shift.cashOut ?? "0")}</strong></div>
          <div><span>Cash Refunds</span><strong>{money(details.shift.cashRefunds ?? "0")}</strong></div>
          <div><span>Expected Cash</span><strong>{details.shift.expectedCash === undefined ? "—" : money(details.shift.expectedCash)}</strong></div>
          <div><span>Actual Cash Counted</span><strong>{details.shift.actualCash === null ? "—" : money(details.shift.actualCash)}</strong></div>
          {details.shift.difference == null
            ? <div><span>Cash Difference</span><strong>—</strong></div>
            : <div><span>{Number(details.shift.difference) < 0 ? "Cash Shortage" : Number(details.shift.difference) > 0 ? "Cash Excess" : "Cash Difference"}</span>
              <strong>{money(Math.abs(Number(details.shift.difference)))}</strong></div>}
          <div><span>Cashier Closing Notes</span><strong>{details.shift.closingNotes || "—"}</strong></div>
          <div><span>Submitted By</span><strong>{details.shift.closedBy || details.shift.cashier}</strong></div>
          <div><span>Closing Date and Time</span><strong>{details.shift.closedAt ? new Date(details.shift.closedAt).toLocaleString("en-KE") : "—"}</strong></div>
          <div><span>Reviewed By</span><strong>{details.shift.reviewedBy || "Not reviewed"}</strong></div>
          <div><span>Reviewed At</span><strong>{details.shift.reviewedAt ? new Date(details.shift.reviewedAt).toLocaleString("en-KE") : "—"}</strong></div>
        </>}
      </div>
      {details.shift.openingNotes && <p className="operation-note">{details.shift.openingNotes}</p>}
      {canReview && details.shift.status === "closed" && <>
        <label className="shift-investigation-notes">Investigation Notes
          <textarea maxLength={2000} value={investigationNotes} onChange={(event) => onInvestigationNotesChange(event.target.value)}
            placeholder="Record the discrepancy investigation and resolution" />
        </label>
        <button className="button button-dark" type="button" disabled={isSavingInvestigation || investigationNotes.trim().length < 3}
          onClick={onSaveInvestigation}>{isSavingInvestigation ? "Saving review…" : "Save Investigation Notes"}</button>
        {details.shift.investigationNotes && <p className="operation-note">Previous investigation: {details.shift.investigationNotes}</p>}
      </>}
      <div className="product-table-wrap shift-grid-wrap"><table className="product-table shift-grid">
        <thead><tr><th>TYPE</th><th>AMOUNT</th><th>REASON</th><th>REFERENCE</th><th>RECORDED BY</th><th>DATE AND TIME</th></tr></thead>
        <tbody>{details.movements.map((movement) => <tr key={movement.id}>
          <td>{movement.type === "deposit" ? "Cash In" : "Cash Out"}</td><td>{money(movement.amount)}</td>
          <td>{movement.reason}</td><td>{movement.reference ?? "—"}</td><td>{movement.recordedBy}</td>
          <td>{new Date(movement.createdAt).toLocaleString("en-KE")}</td>
        </tr>)}</tbody>
      </table>{!details.movements.length && <EmptyState title="No cash movements" detail="This shift has no recorded cash movements." />}</div>
    </>}
  </section>;
}
