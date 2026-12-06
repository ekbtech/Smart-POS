import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpDown, Plus, Search, X } from "lucide-react";
import { useState } from "react";
import { useEffect } from "react";
import type { FormEvent } from "react";
import { api, getErrorMessage, type User } from "../../api";
import { SpreadsheetGrid } from "../../SpreadsheetGrid";
import { RecordModal as RecordEditModal } from "../../RecordModal";
import { AccessDeniedPage, EmptyState, ErrorBanner, LoadingRows, PageHeader, dateInputValue, money } from "../../shared";

export function InventoryPage({ user, view }: {
  user: User;
  view: "on-hand" | "expiring" | "transfers" | "counts" | "movements";
}) {
  const query = useQueryClient();
  const [search, setSearch] = useState("");
  const [stockFilter, setStockFilter] = useState("");
  const [inventorySort, setInventorySort] = useState("name");
  const [inventoryDirection, setInventoryDirection] = useState<"asc" | "desc">("asc");
  const [inventoryPage, setInventoryPage] = useState(1);
  const [error, setError] = useState("");
  const canAdjust = user.roles.some((role) => ["admin", "manager", "inventory_manager"].includes(role));
  const inventorySummary = useQuery({
    queryKey: ["inventory-summary"],
    queryFn: async () => (await api.get<{ summary: {
      totalProducts: number; totalStock: string; lowStockProducts: number;
      outOfStockProducts: number; stockValuation: string; uncostedProducts: number;
    } }>("/inventory/summary")).data.summary,
    enabled: view === "on-hand",
  });
  const inventory = useQuery({
    queryKey: ["inventory", search],
    queryFn: async () => (await api.get<{ items: Array<{
      id: number; sku: string; name: string; category: string; unit: string; onHand: string;
      reserved: string; available: string; reorderLevel: string; updatedAt: string; hasImage: boolean; cost: string | null;
    }>; movements: Array<{
      id: number; product: string; sku: string; type: string; quantity: string;
      reference: string | null; createdBy: string; createdAt: string;
    }> }>("/inventory", { params: { search } })).data,
    enabled: view === "on-hand" || view === "movements",
  });
  useEffect(() => {
    setInventoryPage(1);
  }, [search, stockFilter, inventorySort, inventoryDirection]);
  const [productId, setProductId] = useState("");
  const [adjustmentOpen, setAdjustmentOpen] = useState(false);
  const [adjustmentDirty, setAdjustmentDirty] = useState(false);
  const [adjustmentError, setAdjustmentError] = useState("");
  const [adjustmentSuccess, setAdjustmentSuccess] = useState("");
  const [direction, setDirection] = useState<"in" | "out">("in");
  const [quantity, setQuantity] = useState("1");
  const [reason, setReason] = useState("");
  const [batchCode, setBatchCode] = useState("");
  const [expiryDate, setExpiryDate] = useState("");
  const [selectedTakeId, setSelectedTakeId] = useState<number | null>(null);
  const [counts, setCounts] = useState<Record<number, string>>({});
  const [transferDestinationId, setTransferDestinationId] = useState("");
  const [transferLines, setTransferLines] = useState([{ productId: "", quantity: "1" }]);
  const [transferNotes, setTransferNotes] = useState("");
  const [transferFormOpen, setTransferFormOpen] = useState(false);
  const [transferFormDirty, setTransferFormDirty] = useState(false);
  const [transferFormError, setTransferFormError] = useState("");
  const [selectedTransferId, setSelectedTransferId] = useState<number | null>(null);
  const [receivedQuantities, setReceivedQuantities] = useState<Record<number, string>>({});
  const adjust = useMutation({
    mutationFn: () => api.post("/inventory/adjustments", {
      productId: Number(productId), direction, quantity, reason,
      batchCode: batchCode || undefined, expiryDate: direction === "in" && expiryDate ? expiryDate : undefined,
    }),
    onSuccess: () => {
      setProductId("");
      setDirection("in");
      setQuantity("1");
      setReason("");
      setBatchCode("");
      setExpiryDate("");
      setAdjustmentDirty(false);
      setAdjustmentError("");
      setAdjustmentOpen(false);
      setAdjustmentSuccess("Stock movement recorded.");
      void query.invalidateQueries({ queryKey: ["inventory"] });
      void query.invalidateQueries({ queryKey: ["inventory-summary"] });
      void query.invalidateQueries({ queryKey: ["products"] });
      void query.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (reason) => setAdjustmentError(getErrorMessage(reason)),
  });
  const expiry = useQuery({
    queryKey: ["inventory-expiry"],
    queryFn: async () => (await api.get<{ batches: Array<{
      id: number; productId: number; name: string; sku: string; batchCode: string | null;
      expiryDate: string; quantity: string; unit: string;
    }> }>("/inventory/expiry", { params: { days: 90 } })).data.batches,
    enabled: canAdjust && view === "expiring",
  });
  const stockTakes = useQuery({
    queryKey: ["stock-takes"],
    queryFn: async () => (await api.get<{ stockTakes: Array<{
      id: number; reference: string; title: string; status: string; createdAt: string;
      countedItems: number; totalItems: number;
    }> }>("/inventory/stock-takes")).data.stockTakes,
    enabled: canAdjust && view === "counts",
  });
  const transferBranches = useQuery({
    queryKey: ["transfer-branches"],
    queryFn: async () => (await api.get<{ branches: Array<{ id: number; name: string; code: string }> }>("/inventory/transfer-branches")).data.branches,
    enabled: canAdjust && view === "transfers",
  });
  const transferProducts = useQuery({
    queryKey: ["transfer-products"],
    queryFn: async () => (await api.get<{ products: Array<{ id: number; sku: string; name: string; unit: string; stock: string }> }>("/products")).data.products,
    enabled: canAdjust && view === "transfers",
  });
  const transfers = useQuery({
    queryKey: ["inventory-transfers"],
    queryFn: async () => (await api.get<{ transfers: Array<{
      id: number; reference: string; sourceBranchId: number; sourceBranch: string; destinationBranchId: number;
      destinationBranch: string; status: string; createdAt: string; itemCount: number;
      quantityDispatched: string | null; quantityReceived: string | null;
    }> }>("/inventory/transfers")).data.transfers,
    enabled: canAdjust && view === "transfers",
  });
  const selectedTransfer = useQuery({
    queryKey: ["inventory-transfer", selectedTransferId],
    queryFn: async () => (await api.get<{ transfer: {
      id: number; reference: string; sourceBranchId: number; sourceBranch: string; destinationBranchId: number;
      destinationBranch: string; status: string; notes: string | null;
      items: Array<{
        productId: number; sku: string; name: string; unit: string; quantityRequested: string;
        quantityDispatched: string | null; quantityReceived: string | null; quantityVariance: string | null;
      }>;
    } }>(`/inventory/transfers/${selectedTransferId}`)).data.transfer,
    enabled: canAdjust && view === "transfers" && selectedTransferId !== null,
  });
  const selectedTake = useQuery({
    queryKey: ["stock-take", selectedTakeId],
    queryFn: async () => (await api.get<{ stockTake: {
      id: number; reference: string; title: string; status: string;
      items: Array<{ productId: number; sku: string; name: string; unit: string; expectedQuantity: string; countedQuantity: string | null }>;
    } }>(`/inventory/stock-takes/${selectedTakeId}`)).data.stockTake,
    enabled: canAdjust && view === "counts" && selectedTakeId !== null,
  });
  const startTake = useMutation({
    mutationFn: async () => (await api.post<{ id: number }>("/inventory/stock-takes", { title: `Stock count · ${new Date().toLocaleDateString("en-KE")}` })).data,
    onSuccess: (take) => {
      setSelectedTakeId(take.id);
      setCounts({});
      void query.invalidateQueries({ queryKey: ["stock-takes"] });
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const completeTake = useMutation({
    mutationFn: () => api.post(`/inventory/stock-takes/${selectedTakeId}/complete`, {
      items: selectedTake.data!.items.map((item) => ({
        productId: item.productId,
        countedQuantity: counts[item.productId] ?? item.countedQuantity ?? "",
      })),
    }),
    onSuccess: () => {
      setSelectedTakeId(null);
      setCounts({});
      setError("");
      void query.invalidateQueries({ queryKey: ["stock-takes"] });
      void query.invalidateQueries({ queryKey: ["inventory"] });
      void query.invalidateQueries({ queryKey: ["inventory-summary"] });
      void query.invalidateQueries({ queryKey: ["inventory-expiry"] });
      void query.invalidateQueries({ queryKey: ["products"] });
      void query.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const createTransfer = useMutation({
    mutationFn: async () => (await api.post<{ id: number }>("/inventory/transfers", {
      destinationBranchId: Number(transferDestinationId),
      notes: transferNotes,
      items: transferLines.map((item) => ({ productId: Number(item.productId), quantity: item.quantity })),
    })).data,
    onSuccess: () => {
      setTransferLines([{ productId: "", quantity: "1" }]);
      setTransferDestinationId("");
      setTransferNotes("");
      setTransferFormDirty(false);
      setTransferFormError("");
      setTransferFormOpen(false);
      void query.invalidateQueries({ queryKey: ["inventory-transfers"] });
    },
    onError: (reason) => setTransferFormError(getErrorMessage(reason)),
  });
  const dispatchTransfer = useMutation({
    mutationFn: (id: number) => api.post(`/inventory/transfers/${id}/dispatch`),
    onSuccess: () => {
      setError("");
      void query.invalidateQueries({ queryKey: ["inventory-transfers"] });
      void query.invalidateQueries({ queryKey: ["inventory"] });
      void query.invalidateQueries({ queryKey: ["inventory-summary"] });
      void query.invalidateQueries({ queryKey: ["products"] });
      void query.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const receiveTransfer = useMutation({
    mutationFn: () => api.post(`/inventory/transfers/${selectedTransferId}/receive`, {
      items: selectedTransfer.data!.items.map((item) => ({
        productId: item.productId,
        receivedQuantity: receivedQuantities[item.productId] ?? item.quantityDispatched ?? "0",
      })),
    }),
    onSuccess: () => {
      setSelectedTransferId(null);
      setReceivedQuantities({});
      setError("");
      void query.invalidateQueries({ queryKey: ["inventory-transfers"] });
      void query.invalidateQueries({ queryKey: ["inventory"] });
      void query.invalidateQueries({ queryKey: ["inventory-summary"] });
      void query.invalidateQueries({ queryKey: ["inventory-expiry"] });
      void query.invalidateQueries({ queryKey: ["products"] });
      void query.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const takeCompleteEnabled = Boolean(selectedTake.data?.items.length)
    && selectedTake.data!.items.every((item) => /^\d{1,9}(\.\d{1,3})?$/.test(counts[item.productId] ?? item.countedQuantity ?? ""));
  const stockCountTotals = selectedTake.data?.items.reduce((totals, item) => {
    const rawCount = counts[item.productId] ?? item.countedQuantity ?? "";
    const expected = Number(item.expectedQuantity);
    const counted = Number(rawCount);
    return {
      expected: totals.expected + expected,
      counted: totals.counted + (Number.isFinite(counted) ? counted : 0),
    };
  }, { expected: 0, counted: 0 });
  const transferQuantityTotal = transferLines.reduce((total, item) => {
    const quantity = Number(item.quantity);
    return total + (Number.isFinite(quantity) && quantity > 0 ? quantity : 0);
  }, 0);
  const transferCreateEnabled = Boolean(transferDestinationId)
    && transferLines.length > 0
    && transferLines.every((item) => /^[1-9]\d*$/.test(item.productId) && /^\d{1,9}(\.\d{1,3})?$/.test(item.quantity) && Number(item.quantity) > 0);
  const closeTransferForm = () => {
    if (createTransfer.isPending) return;
    if (transferFormDirty && !window.confirm("Discard your unsaved transfer draft?")) return;
    setTransferFormOpen(false);
    setTransferFormDirty(false);
    setTransferFormError("");
    setTransferDestinationId("");
    setTransferLines([{ productId: "", quantity: "1" }]);
    setTransferNotes("");
  };
  const openTransferForm = () => {
    setTransferDestinationId("");
    setTransferLines([{ productId: "", quantity: "1" }]);
    setTransferNotes("");
    setTransferFormDirty(false);
    setTransferFormError("");
    setTransferFormOpen(true);
  };
  const transferReceiveEnabled = Boolean(selectedTransfer.data?.items.length)
    && selectedTransfer.data!.items.every((item) => {
      const value = receivedQuantities[item.productId] ?? item.quantityDispatched ?? "";
      return /^\d{1,9}(\.\d{1,3})?$/.test(value) && Number(value) <= Number(item.quantityDispatched);
    });
  const transferReceivingTotals = selectedTransfer.data?.items.reduce((totals, item) => {
    const receiving = Number(receivedQuantities[item.productId] ?? item.quantityDispatched ?? "0");
    return {
      requested: totals.requested + Number(item.quantityRequested),
      dispatched: totals.dispatched + Number(item.quantityDispatched ?? 0),
      received: totals.received + Number(item.quantityReceived ?? 0),
      receiving: totals.receiving + (Number.isFinite(receiving) && receiving > 0 ? receiving : 0),
    };
  }, { requested: 0, dispatched: 0, received: 0, receiving: 0 });
  const closeTransferDetails = () => {
    if (receiveTransfer.isPending) return;
    const hasChanges = Object.entries(receivedQuantities).some(([productId, value]) => {
      const item = selectedTransfer.data?.items.find((candidate) => candidate.productId === Number(productId));
      return value !== (item?.quantityDispatched ?? "");
    });
    if (hasChanges && !window.confirm("Discard your unsaved receiving quantities?")) return;
    setSelectedTransferId(null);
    setReceivedQuantities({});
  };
  const closeStockCount = () => {
    if (completeTake.isPending) return;
    if (Object.keys(counts).length && !window.confirm("Discard your unsaved stock counts?")) return;
    setSelectedTakeId(null);
    setCounts({});
  };
  const closeAdjustment = () => {
    if (adjust.isPending) return;
    if (adjustmentDirty && !window.confirm("Discard your unsaved stock adjustment?")) return;
    setAdjustmentOpen(false);
    setAdjustmentDirty(false);
    setAdjustmentError("");
    setProductId("");
    setDirection("in");
    setQuantity("1");
    setReason("");
    setBatchCode("");
    setExpiryDate("");
  };
  const openAdjustment = (selectedProductId: number) => {
    setProductId(String(selectedProductId));
    setDirection("in");
    setQuantity("1");
    setReason("");
    setBatchCode("");
    setExpiryDate("");
    setAdjustmentDirty(false);
    setAdjustmentError("");
    setAdjustmentSuccess("");
    setAdjustmentOpen(true);
  };
  const submitAdjustment = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!productId) {
      setAdjustmentError("Select a product to adjust.");
      return;
    }
    if (!/^\d{1,9}(\.\d{1,3})?$/.test(quantity) || Number(quantity) <= 0) {
      setAdjustmentError("Enter a quantity greater than zero with up to 3 decimal places.");
      return;
    }
    if (reason.trim().length < 3 || reason.trim().length > 500) {
      setAdjustmentError("Enter a reason between 3 and 500 characters.");
      return;
    }
    setAdjustmentError("");
    adjust.mutate();
  };
  const filteredInventory = (inventory.data?.items ?? [])
    .filter((item) => {
      const available = Number(item.available);
      if (stockFilter === "in_stock") return available > Number(item.reorderLevel);
      if (stockFilter === "low_stock") return available > 0 && available <= Number(item.reorderLevel);
      if (stockFilter === "out_of_stock") return available <= 0;
      return true;
    })
    .sort((first, second) => {
      const result = inventorySort === "stock"
        ? Number(first.available) - Number(second.available)
        : inventorySort === "updated"
          ? Date.parse(first.updatedAt) - Date.parse(second.updatedAt)
          : first.name.localeCompare(second.name);
      return inventoryDirection === "asc" ? result : -result;
    });
  const inventoryPageSize = 20;
  const inventoryPageCount = Math.max(1, Math.ceil(filteredInventory.length / inventoryPageSize));
  const inventoryPageItems = filteredInventory.slice((inventoryPage - 1) * inventoryPageSize, inventoryPage * inventoryPageSize);
  const viewHeadings = {
    "on-hand": "On-hand Inventory",
    expiring: "Expiring Batches",
    transfers: "Inter-branch Transfers",
    counts: "Stock Counts",
    movements: "Recent Movements",
  } as const;
  if (!canAdjust && view !== "on-hand" && view !== "movements") return <AccessDeniedPage />;
  return (
    <section className="page-content operations-page inventory-page">
      <PageHeader eyebrow="STOCK CONTROL" title={viewHeadings[view]} detail="Manage branch stock and keep every inventory operation auditable." />
      {error && <ErrorBanner message={error} onRetry={() => setError("")} />}
      {view === "on-hand" && adjustmentSuccess && <div role="status" className="success-banner">
        {adjustmentSuccess}<button type="button" onClick={() => setAdjustmentSuccess("")} aria-label="Dismiss"><X size={15} /></button>
      </div>}
      {(view === "on-hand" || view === "movements") && inventory.isError
        && <ErrorBanner message={getErrorMessage(inventory.error)} onRetry={() => void inventory.refetch()} />}
      {view === "on-hand" && inventorySummary.isError
        && <ErrorBanner message={getErrorMessage(inventorySummary.error)} onRetry={() => void inventorySummary.refetch()} />}
      {view === "on-hand" && <>
      <div className="inventory-metrics">
        <div className="inventory-metric"><span>TOTAL PRODUCTS</span><strong>{inventorySummary.data?.totalProducts ?? "—"}</strong><small>Active catalogue items</small></div>
        <div className="inventory-metric"><span>STOCK QUANTITY</span><strong>{inventorySummary.data ? Number(inventorySummary.data.totalStock).toLocaleString("en-KE", { maximumFractionDigits: 3 }) : "—"}</strong><small>Available units</small></div>
        <button aria-pressed={stockFilter === "low_stock"} className={`inventory-metric metric-warning ${stockFilter === "low_stock" ? "selected" : ""}`} onClick={() => setStockFilter((current) => current === "low_stock" ? "" : "low_stock")}><span>LOW STOCK</span><strong>{inventorySummary.data?.lowStockProducts ?? "—"}</strong><small>At or below reorder level</small></button>
        <button aria-pressed={stockFilter === "out_of_stock"} className={`inventory-metric metric-danger ${stockFilter === "out_of_stock" ? "selected" : ""}`} onClick={() => setStockFilter((current) => current === "out_of_stock" ? "" : "out_of_stock")}><span>OUT OF STOCK</span><strong>{inventorySummary.data?.outOfStockProducts ?? "—"}</strong><small>Needs replenishment</small></button>
        <div className="inventory-metric metric-value-card"><span>STOCK VALUATION</span><strong>{inventorySummary.data ? money(inventorySummary.data.stockValuation) : "—"}</strong><small>{inventorySummary.data?.uncostedProducts ? `Excludes ${inventorySummary.data.uncostedProducts} products without cost` : "At purchase cost"}</small></div>
      </div>
      {canAdjust && adjustmentOpen && <RecordEditModal
        title={`Adjust stock${inventory.data?.items.find((item) => String(item.id) === productId)?.name
          ? ` · ${inventory.data.items.find((item) => String(item.id) === productId)!.name}` : ""}`}
        className="inventory-adjustment-modal"
        closeDisabled={adjust.isPending}
        onRequestClose={closeAdjustment}
        actions={<>
          <button className="button button-light" type="button" onClick={closeAdjustment} disabled={adjust.isPending}>Cancel</button>
          <button className="button button-dark" type="submit" form="inventory-adjustment-form" disabled={adjust.isPending || !productId}>
            {adjust.isPending ? "Saving…" : "Record movement"}
          </button>
        </>}
      >
        {adjustmentError && <ErrorBanner message={adjustmentError} onRetry={() => setAdjustmentError("")} />}
        <form id="inventory-adjustment-form" className="operation-form" onSubmit={submitAdjustment}>
          <label>Product<select value={productId} onChange={(event) => { setProductId(event.target.value); setAdjustmentDirty(true); }} required>
            <option value="">Select product</option>{inventory.data?.items.map((item) => <option value={item.id} key={item.id}>{item.name} · {item.sku}</option>)}
          </select></label>
          <label>Movement<select value={direction} onChange={(event) => { setDirection(event.target.value as "in" | "out"); setAdjustmentDirty(true); }}>
            <option value="in">Stock in</option><option value="out">Stock out</option>
          </select></label>
          <label>Quantity<input value={quantity} inputMode="decimal" onChange={(event) => { setQuantity(event.target.value); setAdjustmentDirty(true); }} required /></label>
          <label>Reason<input value={reason} onChange={(event) => { setReason(event.target.value); setAdjustmentDirty(true); }} placeholder="e.g. Stock count correction" minLength={3} maxLength={500} required /></label>
          {direction === "in" && <>
            <label>Batch / lot code<input value={batchCode} onChange={(event) => { setBatchCode(event.target.value); setAdjustmentDirty(true); }} placeholder="Optional" maxLength={80} /></label>
            <label>Expiry date<input type="date" value={expiryDate} onChange={(event) => { setExpiryDate(event.target.value); setAdjustmentDirty(true); }} /></label>
          </>}
        </form>
      </RecordEditModal>}
      <section className="panel operation-table-panel">
        <div className="products-toolbar"><div><div className="eyebrow">BRANCH BALANCES</div><h2>On-hand inventory</h2></div><label className="table-search"><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search name or SKU" /></label></div>
        <div className="inventory-controls">
          <select aria-label="Filter inventory by stock status" value={stockFilter} onChange={(event) => setStockFilter(event.target.value)}>
            <option value="">All stock statuses</option><option value="in_stock">In stock</option><option value="low_stock">Low stock</option><option value="out_of_stock">Out of stock</option>
          </select>
          <select aria-label="Sort inventory" value={inventorySort} onChange={(event) => setInventorySort(event.target.value)}>
            <option value="name">Sort: Product name</option><option value="stock">Sort: Available stock</option><option value="updated">Sort: Last updated</option>
          </select>
          <button className="small-action" type="button" onClick={() => setInventoryDirection((current) => current === "asc" ? "desc" : "asc")}><ArrowUpDown size={14} /> {inventoryDirection === "asc" ? "Ascending" : "Descending"}</button>
        </div>
        {inventory.data?.items.length === 250 && <p className="inventory-result-limit">Showing at most 250 matching products. Narrow the search to find other items.</p>}
        {inventory.isPending ? <LoadingRows /> : <div className="product-table-wrap"><table className="product-table inventory-table"><thead><tr><th>PRODUCT</th><th>SKU</th><th>CURRENT STOCK</th><th>RESERVED</th><th>AVAILABLE</th><th>REORDER LEVEL</th><th>STATUS</th><th>LAST UPDATED</th>{canAdjust && <th>ACTION</th>}</tr></thead><tbody>
          {inventoryPageItems.map((item) => {
            const available = Number(item.available);
            const status = available <= 0 ? "OUT OF STOCK" : available <= Number(item.reorderLevel) ? "LOW STOCK" : "IN STOCK";
            const statusClass = available <= 0 ? "status-out" : status === "LOW STOCK" ? "status-low" : "";
            return <tr key={item.id}>
              <td><div className="table-product-name">
                {item.hasImage ? <img className="product-thumbnail" src={`/api/products/${item.id}/image`} alt="" loading="lazy" /> : <span>{item.name.slice(0, 1).toUpperCase()}</span>}
                <div><strong>{item.name}</strong><small>{item.category} · {item.unit}</small></div>
              </div></td>
              <td className="sku-cell">{item.sku}</td><td className="stock-cell">{Number(item.onHand).toFixed(3)}</td>
              <td>{Number(item.reserved).toFixed(3)}</td><td className="stock-cell">{available.toFixed(3)}</td>
              <td>{Number(item.reorderLevel).toFixed(3)}</td>
              <td><span className={`product-status ${statusClass}`}><i /> {status}</span></td>
              <td>{new Date(item.updatedAt).toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" })}</td>
              {canAdjust && <td><button className="small-action" type="button" onClick={() => openAdjustment(item.id)}>Adjust</button></td>}
            </tr>;
          })}
        </tbody></table>{!inventoryPageItems.length && <EmptyState title="No inventory to show" detail="Adjust the search or status filter, or register products to start tracking stock." />}</div>}
        {filteredInventory.length > inventoryPageSize && <div className="catalogue-pagination"><span>Showing {(inventoryPage - 1) * inventoryPageSize + 1}–{Math.min(inventoryPage * inventoryPageSize, filteredInventory.length)} of {filteredInventory.length}{inventory.data?.items.length === 250 ? " (first 250 results)" : ""}</span><div><button className="small-action" disabled={inventoryPage <= 1} onClick={() => setInventoryPage((current) => Math.max(1, current - 1))}>Previous</button><span>Page {inventoryPage} of {inventoryPageCount}</span><button className="small-action" disabled={inventoryPage >= inventoryPageCount} onClick={() => setInventoryPage((current) => current + 1)}>Next</button></div></div>}
      </section>
      </>}
      {view === "expiring" && canAdjust && <section className="panel operation-table-panel">
        <div className="panel-heading"><div><div className="eyebrow">DATE-SENSITIVE STOCK</div><h2>Expiring batches</h2></div><span className="pending-pill">Next 90 days · expired first</span></div>
        {expiry.isError && <ErrorBanner message={getErrorMessage(expiry.error)} onRetry={() => void expiry.refetch()} />}
        <div className="product-table-wrap"><table className="product-table"><thead><tr><th>PRODUCT</th><th>BATCH</th><th>EXPIRY DATE</th><th>QUANTITY</th><th>STATUS</th></tr></thead><tbody>
          {expiry.data?.map((batch) => {
            const expired = batch.expiryDate < dateInputValue(new Date());
            return <tr key={batch.id}><td><div className="report-product"><strong>{batch.name}</strong><small>{batch.sku}</small></div></td><td>{batch.batchCode ?? "—"}</td><td>{batch.expiryDate}</td><td>{Number(batch.quantity).toLocaleString("en-KE")} {batch.unit}</td><td><span className={`product-status ${expired ? "status-low" : ""}`}><i /> {expired ? "EXPIRED" : "EXPIRING"}</span></td></tr>;
          })}
        </tbody></table>{!expiry.isPending && !expiry.data?.length && <EmptyState title="No near-expiry stock" detail="Tracked batches expiring within 90 days will appear here." />}</div>
      </section>}
      {view === "transfers" && canAdjust && <section className="panel operation-form-panel">
        <div className="panel-heading"><div><div className="eyebrow">BRANCH OPERATIONS</div><h2>Inter-branch transfers</h2></div>
          {transferBranches.data?.length ? <button className="button button-dark" type="button" onClick={openTransferForm}><Plus size={15} /> Create transfer</button> : null}
        </div>
        {transferBranches.isError && <ErrorBanner message={getErrorMessage(transferBranches.error)} onRetry={() => void transferBranches.refetch()} />}
        {transferProducts.isError && <ErrorBanner message={getErrorMessage(transferProducts.error)} onRetry={() => void transferProducts.refetch()} />}
        {!transferBranches.data?.length && !transferBranches.isPending
          && <EmptyState title="No destination branches" detail="Add another branch before creating an inter-branch transfer." />}
        {transfers.isError && <ErrorBanner message={getErrorMessage(transfers.error)} onRetry={() => void transfers.refetch()} />}
        <div className="product-table-wrap"><table className="product-table"><thead><tr><th>REFERENCE</th><th>FROM / TO</th><th>ITEMS</th><th>STATUS</th><th>CREATED</th><th>ACTION</th></tr></thead><tbody>
          {transfers.data?.map((transfer) => <tr key={transfer.id}>
            <td className="sku-cell">{transfer.reference}</td>
            <td>{transfer.sourceBranch} → {transfer.destinationBranch}</td>
            <td>{transfer.itemCount}{transfer.quantityDispatched ? ` · sent ${Number(transfer.quantityDispatched).toFixed(3)}` : ""}{transfer.quantityReceived ? ` · received ${Number(transfer.quantityReceived).toFixed(3)}` : ""}</td>
            <td><span className={`product-status ${transfer.status === "in_transit" ? "status-low" : ""}`}><i /> {transfer.status.replace("_", " ").toUpperCase()}</span></td>
            <td>{new Date(transfer.createdAt).toLocaleDateString("en-KE")}</td>
            <td className="row-actions">
              {transfer.status === "draft" && transfer.sourceBranchId === user.branchId && <button className="small-action" onClick={() => dispatchTransfer.mutate(transfer.id)} disabled={dispatchTransfer.isPending}>Dispatch</button>}
              {transfer.status === "in_transit" && transfer.destinationBranchId === user.branchId && <button className="small-action" onClick={() => { setSelectedTransferId(transfer.id); setReceivedQuantities({}); }}>Receive</button>}
              <button className="small-action" onClick={() => { setSelectedTransferId(transfer.id); setReceivedQuantities({}); }}>Details</button>
            </td>
          </tr>)}
        </tbody></table>{!transfers.isPending && !transfers.data?.length && <EmptyState title="No transfers yet" detail="Draft transfers will appear for both sending and receiving branches." />}</div>
        {transferFormOpen && <RecordEditModal
          title="Create inter-branch transfer"
          className="inventory-transfer-modal"
          closeDisabled={createTransfer.isPending}
          onRequestClose={closeTransferForm}
          actions={<>
            <button className="button button-light" type="button" onClick={closeTransferForm} disabled={createTransfer.isPending}>Cancel</button>
            <button className="button button-dark" type="submit" form="inventory-transfer-form"
              disabled={!transferCreateEnabled || createTransfer.isPending}>
              {createTransfer.isPending ? "Saving…" : "Create draft transfer"}
            </button>
          </>}
        >
          {transferFormError && <ErrorBanner message={transferFormError} onRetry={() => setTransferFormError("")} />}
          <form id="inventory-transfer-form" className="operation-form" onSubmit={(event) => {
            event.preventDefault();
            if (!transferCreateEnabled) {
              setTransferFormError("Select a destination, product, and valid quantity for each row.");
              return;
            }
            setTransferFormError("");
            createTransfer.mutate();
          }}>
            <label>Destination branch<select value={transferDestinationId} onChange={(event) => {
              setTransferDestinationId(event.target.value);
              setTransferFormDirty(true);
            }} required><option value="">Select branch</option>{transferBranches.data?.map((branch) => <option value={branch.id} key={branch.id}>{branch.name} · {branch.code}</option>)}</select></label>
            <label>Notes<input value={transferNotes} onChange={(event) => {
              setTransferNotes(event.target.value);
              setTransferFormDirty(true);
            }} maxLength={500} placeholder="Optional transfer notes" /></label>
            <div className="product-table-wrap spreadsheet-grid-wrap transfer-entry-grid-wrap">
              <SpreadsheetGrid className="transfer-entry-grid" onAddRow={() => {
                if (transferLines.length < 100) {
                  setTransferLines((current) => [...current, { productId: "", quantity: "1" }]);
                  setTransferFormDirty(true);
                }
              }}>
                <thead><tr><th>No.</th><th>Product</th><th>Available</th><th>Quantity</th><th>Action</th></tr></thead>
                <tbody>{transferLines.map((item, index) => {
                  const product = transferProducts.data?.find((candidate) => String(candidate.id) === item.productId);
                  return <tr key={`transfer-row-${index}`}>
                    <td>{index + 1}</td>
                    <td><select aria-label={`Product for transfer row ${index + 1}`} value={item.productId}
                      onChange={(event) => {
                        setTransferLines((current) => current.map((line, lineIndex) =>
                          lineIndex === index ? { ...line, productId: event.target.value } : line));
                        setTransferFormDirty(true);
                      }} required>
                      <option value="">Select product</option>
                      {transferProducts.data?.map((productOption) => <option value={productOption.id} key={productOption.id}>
                        {productOption.name} · {productOption.sku}
                      </option>)}
                    </select></td>
                    <td>{product ? `${Number(product.stock).toFixed(3)} ${product.unit}` : "—"}</td>
                    <td><input aria-label={`Quantity for transfer row ${index + 1}`} type="number" min="0.001" step="0.001"
                      value={item.quantity} onChange={(event) => {
                        setTransferLines((current) => current.map((line, lineIndex) =>
                          lineIndex === index ? { ...line, quantity: event.target.value } : line));
                        setTransferFormDirty(true);
                      }} required /></td>
                    <td><button className="small-action reject-action" type="button" disabled={transferLines.length <= 1}
                      onClick={() => {
                        setTransferLines((current) => current.filter((_line, lineIndex) => lineIndex !== index));
                        setTransferFormDirty(true);
                      }}>Remove</button></td>
                  </tr>;
                })}</tbody>
                <tfoot><tr><th colSpan={3}>Total quantity to transfer</th><th>{transferQuantityTotal.toLocaleString("en-KE", { maximumFractionDigits: 3 })}</th><td /></tr></tfoot>
              </SpreadsheetGrid>
            </div>
            <div className="transfer-form-actions">
              <button className="small-action" type="button" onClick={() => {
                setTransferLines((current) => [...current, { productId: "", quantity: "1" }]);
                setTransferFormDirty(true);
              }} disabled={transferLines.length >= 100}>Add Row</button>
            </div>
            <p className="operation-note">Stock moves only when the source branch dispatches. The destination branch records received quantities and any shortage.</p>
          </form>
        </RecordEditModal>}
        {selectedTransferId !== null && <RecordEditModal
          title={selectedTransfer.data?.reference ?? "Transfer details"}
          closeDisabled={receiveTransfer.isPending}
          onRequestClose={closeTransferDetails}
          actions={<>
            <button type="button" className="button button-light" onClick={closeTransferDetails} disabled={receiveTransfer.isPending}>Close</button>
            {selectedTransfer.data?.status === "in_transit" && selectedTransfer.data.destinationBranchId === user.branchId
              && <button type="button" className="button button-dark" onClick={() => receiveTransfer.mutate()}
                disabled={!transferReceiveEnabled || receiveTransfer.isPending}>
                {receiveTransfer.isPending ? "Recording receipt…" : "Confirm receipt"}
              </button>}
          </>}
        >
          <div className="stock-count-editor">
          <div className="eyebrow">TRANSFER DETAILS</div>
          {selectedTransfer.isError && <ErrorBanner message={getErrorMessage(selectedTransfer.error)} onRetry={() => void selectedTransfer.refetch()} />}
          {selectedTransfer.data && <>
            <p className="operation-note">{selectedTransfer.data.sourceBranch} → {selectedTransfer.data.destinationBranch}{selectedTransfer.data.notes ? ` · ${selectedTransfer.data.notes}` : ""}</p>
            <div className="product-table-wrap spreadsheet-grid-wrap"><SpreadsheetGrid className="transfer-receiving-grid"><thead><tr><th>PRODUCT</th><th>REQUESTED / SENT</th><th>RECEIVED</th>{selectedTransfer.data.status === "in_transit" && selectedTransfer.data.destinationBranchId === user.branchId && <th>RECEIVING COUNT</th>}</tr></thead><tbody>
              {selectedTransfer.data.items.map((item) => <tr key={item.productId}>
                <td><div className="report-product"><strong>{item.name}</strong><small>{item.sku} · {item.unit}</small></div></td>
                <td>{Number(item.quantityRequested).toFixed(3)} / {item.quantityDispatched === null ? "—" : Number(item.quantityDispatched).toFixed(3)}</td>
                <td>{item.quantityReceived === null ? "—" : <>{Number(item.quantityReceived).toFixed(3)}{item.quantityVariance && Number(item.quantityVariance) !== 0 ? ` (${Number(item.quantityVariance).toFixed(3)})` : ""}</>}</td>
                {selectedTransfer.data.status === "in_transit" && selectedTransfer.data.destinationBranchId === user.branchId && <td><input aria-label={`Received ${item.name}`} type="number" min="0" max={item.quantityDispatched ?? undefined} step="0.001" value={receivedQuantities[item.productId] ?? item.quantityDispatched ?? ""} onChange={(event) => setReceivedQuantities((current) => ({ ...current, [item.productId]: event.target.value }))} /></td>}
              </tr>)}
            </tbody><tfoot><tr><th>Total</th>
              <th>{transferReceivingTotals?.requested.toFixed(3) ?? "0.000"} / {transferReceivingTotals?.dispatched.toFixed(3) ?? "0.000"}</th>
              <th>{transferReceivingTotals?.received.toFixed(3) ?? "0.000"}</th>
              {selectedTransfer.data.status === "in_transit" && selectedTransfer.data.destinationBranchId === user.branchId
                && <th>{transferReceivingTotals?.receiving.toFixed(3) ?? "0.000"}</th>}
            </tr></tfoot></SpreadsheetGrid></div>
          </>}
          </div>
        </RecordEditModal>}
      </section>}
      {view === "counts" && canAdjust && <section className="panel operation-table-panel">
        <div className="panel-heading"><div><div className="eyebrow">PHYSICAL INVENTORY</div><h2>Stock counts</h2></div><button className="button button-dark" onClick={() => startTake.mutate()} disabled={startTake.isPending}>{startTake.isPending ? "Starting…" : "Start full count"}</button></div>
        {stockTakes.isError && <ErrorBanner message={getErrorMessage(stockTakes.error)} onRetry={() => void stockTakes.refetch()} />}
        <div className="product-table-wrap"><table className="product-table"><thead><tr><th>REFERENCE</th><th>COUNT</th><th>STATUS</th><th>STARTED</th><th>ACTION</th></tr></thead><tbody>
          {stockTakes.data?.map((take) => <tr key={take.id}><td className="sku-cell">{take.reference}<br />{take.title}</td><td>{take.countedItems} / {take.totalItems}</td><td>{take.status.toUpperCase()}</td><td>{new Date(take.createdAt).toLocaleDateString("en-KE")}</td><td>{take.status === "draft" && <button className="small-action" onClick={() => { setSelectedTakeId(take.id); setCounts({}); }}>Continue count</button>}</td></tr>)}
        </tbody></table>{!stockTakes.isPending && !stockTakes.data?.length && <EmptyState title="No stock counts yet" detail="Start a full count to reconcile physical quantities with the inventory ledger." />}</div>
        {selectedTakeId !== null && <RecordEditModal
          title={selectedTake.data?.title ?? "Draft stock count"}
          closeDisabled={completeTake.isPending}
          onRequestClose={closeStockCount}
          actions={<>
            <button type="button" className="button button-light" onClick={closeStockCount} disabled={completeTake.isPending}>Close</button>
            <button type="button" className="button button-dark" onClick={() => completeTake.mutate()}
              disabled={!takeCompleteEnabled || completeTake.isPending}>
              {completeTake.isPending ? "Reconciling…" : "Complete count and reconcile stock"}
            </button>
          </>}
        >
          <div className="stock-count-editor">
          <div className="eyebrow">DRAFT STOCK COUNT</div>
          {selectedTake.isError && <ErrorBanner message={getErrorMessage(selectedTake.error)} onRetry={() => void selectedTake.refetch()} />}
          {selectedTake.data && <div className="product-table-wrap spreadsheet-grid-wrap"><SpreadsheetGrid className="stock-count-grid"><thead><tr><th>PRODUCT</th><th>SYSTEM QTY</th><th>PHYSICAL COUNT</th><th>VARIANCE</th></tr></thead><tbody>
            {selectedTake.data.items.map((item) => {
              const rawCount = counts[item.productId] ?? item.countedQuantity ?? "";
              const counted = Number(rawCount);
              const variance = rawCount && Number.isFinite(counted) ? counted - Number(item.expectedQuantity) : null;
              return <tr key={item.productId}>
                <td><div className="report-product"><strong>{item.name}</strong><small>{item.sku} · {item.unit}</small></div></td>
                <td>{Number(item.expectedQuantity).toLocaleString("en-KE")}</td>
                <td><input aria-label={`Count ${item.name}`} type="number" min="0" step="0.001" value={rawCount}
                  onChange={(event) => setCounts((current) => ({ ...current, [item.productId]: event.target.value }))} /></td>
                <td>{variance === null ? "—" : variance.toFixed(3)}</td>
              </tr>;
            })}
          </tbody><tfoot><tr><th>Total</th><th>{stockCountTotals?.expected.toFixed(3) ?? "0.000"}</th>
            <th>{takeCompleteEnabled ? stockCountTotals?.counted.toFixed(3) : "Incomplete"}</th>
            <th>{takeCompleteEnabled ? ((stockCountTotals?.counted ?? 0) - (stockCountTotals?.expected ?? 0)).toFixed(3) : "—"}</th>
          </tr></tfoot></SpreadsheetGrid></div>}
          </div>
        </RecordEditModal>}
      </section>}
      {view === "movements" && <section className="panel operation-table-panel"><div className="panel-heading"><div><div className="eyebrow">AUDIT TRAIL</div><h2>Recent movements</h2></div></div>
        <div className="product-table-wrap"><table className="product-table"><thead><tr><th>PRODUCT</th><th>MOVEMENT</th><th>QUANTITY</th><th>REFERENCE</th><th>RECORDED BY</th><th>DATE</th></tr></thead><tbody>{inventory.data?.movements.map((item) => <tr key={item.id}><td><div className="table-product-name"><div><strong>{item.product}</strong><small>{item.sku}</small></div></div></td><td className="sku-cell">{item.type.replace("_", " ").toUpperCase()}</td><td className="stock-cell">{Number(item.quantity).toFixed(3)}</td><td>{item.reference ?? "—"}</td><td>{item.createdBy}</td><td>{new Date(item.createdAt).toLocaleString("en-KE")}</td></tr>)}</tbody></table>{!inventory.data?.movements.length && <EmptyState title="No stock movements" detail="Receipts and adjustments will be recorded here." />}</div>
      </section>}
    </section>
  );
}
