import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { api, getErrorMessage, type User } from "../../api";
import { createUuid } from "../../uuid";
import { SpreadsheetGrid } from "../../SpreadsheetGrid";
import { RecordModal as RecordEditModal } from "../../RecordModal";
import { EmptyState, ErrorBanner, LoadingRows, PageHeader, canCreateManualPurchaseOrder, money } from "../../shared";

type PurchaseRequestProduct = {
  id: number; sku: string; name: string; unit: string; purchasePrice: string | null; taxRate: string;
};

type PurchaseRequestLineDraft = { productId: string; quantity: string; unitCost: string; discountAmount: string };

type ManualOrderLineDraft = { productId: string; productSearch: string; quantity: string; unitCost: string };

type PurchaseRequestSummary = {
  id: number; requestNumber: string; requestType: "purchase_request" | "manual_order";
  supplierId: number | null; requestedBy: number; supplier: string | null; requester: string; status: string;
  notes: string | null; subtotal: string; discount: string; tax: string; total: string; itemCount: number;
  requestedQuantity: string; submittedAt: string | null; createdAt: string; reviewedBy: string | null;
  reviewedAt: string | null; rejectionReason: string | null; adminComments: string | null; purchaseOrderNumber: string | null;
};

type PurchaseRequestDetail = {
  request: PurchaseRequestSummary;
  items: Array<{
    id: number; productId: number | null; sku: string; name: string; unit: string; quantity: string;
    unitCost: string; taxRate: string; subtotal: string; discountAmount: string; taxAmount: string; total: string;
  }>;
};

type PurchaseOrderSummary = {
  id: number; orderNumber: string; status: string; supplier: string | null; createdBy: string;
  createdAt: string; itemCount: number; orderedQuantity: string; receivedQuantity: string; totalAmount: string;
};

type PurchaseOrderDetail = {
  order: {
    id: number; orderNumber: string; status: string; supplier: string | null; createdBy: string;
    notes: string | null; createdAt: string; totalAmount: string;
  };
  items: Array<{
    id: number; productId: number; name: string; sku: string; quantityOrdered: string;
    quantityReceived: string; unitCost: string;
  }>;
  receipts: Array<{
    id: number; reference: string | null; receivedAt: string; receivedBy: string;
    items: Array<{ product: string; quantity: string; unitCost: string }>;
  }>;
};

type PurchaseRequestNotification = {
  id: number; requestId: number; requestNumber: string; eventType: string; message: string;
  readAt: string | null; createdAt: string;
};

const emptyPurchaseRequestLine = (): PurchaseRequestLineDraft => ({
  productId: "", quantity: "1", unitCost: "0.00", discountAmount: "0.00",
});

const emptyManualOrderLine = (): ManualOrderLineDraft => ({
  productId: "", productSearch: "", quantity: "1", unitCost: "0.00",
});

const manualOrderProductLabel = (product: PurchaseRequestProduct) => `${product.name} · ${product.sku}`;

const roundPurchaseMoney = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

function PurchaseRequestLineEditor({
  items, products, onChange, useProductTaxRate = true,
}: {
  items: PurchaseRequestLineDraft[];
  products: PurchaseRequestProduct[];
  onChange: (items: PurchaseRequestLineDraft[]) => void;
  useProductTaxRate?: boolean;
}) {
  const lines = items.map((item) => {
    const product = products.find((candidate) => String(candidate.id) === item.productId);
    const quantity = Number(item.quantity);
    const unitCost = Number(item.unitCost);
    const discount = Number(item.discountAmount);
    const subtotal = Number.isFinite(quantity) && Number.isFinite(unitCost) ? roundPurchaseMoney(quantity * unitCost) : 0;
    const safeDiscount = Number.isFinite(discount) ? discount : 0;
    const taxRate = useProductTaxRate ? Number(product?.taxRate ?? 0) : 0;
    const tax = roundPurchaseMoney(Math.max(0, subtotal - safeDiscount) * taxRate / 100);
    return { product, subtotal, discount: safeDiscount, tax, total: roundPurchaseMoney(subtotal - safeDiscount + tax) };
  });
  const totals = lines.reduce((result, line) => ({
    subtotal: result.subtotal + line.subtotal,
    discount: result.discount + line.discount,
    tax: result.tax + line.tax,
    total: result.total + line.total,
  }), { subtotal: 0, discount: 0, tax: 0, total: 0 });
  const updateLine = (index: number, patch: Partial<PurchaseRequestLineDraft>) => {
    onChange(items.map((item, current) => current === index ? { ...item, ...patch } : item));
  };
  return <>
    <div className="product-table-wrap spreadsheet-grid-wrap purchase-request-grid-wrap"><SpreadsheetGrid
      className="purchase-request-grid" onAddRow={() => {
        if (items.length < 100) onChange([...items, emptyPurchaseRequestLine()]);
      }}>
      <thead><tr><th>PRODUCT</th><th>QUANTITY</th><th>UNIT PRICE (KES)</th><th>DISCOUNT (KES)</th><th>TAX</th><th>LINE TOTAL</th><th /></tr></thead>
      <tbody>{items.map((item, index) => {
        const line = lines[index];
        const invalidDiscount = line.discount > line.subtotal;
        return <tr key={`purchase-line-${index}`}>
          <td><select required aria-label="Product" value={item.productId} onChange={(event) => {
            const product = products.find((candidate) => String(candidate.id) === event.target.value);
            updateLine(index, {
              productId: event.target.value,
              unitCost: product?.purchasePrice ?? "0.00",
            });
          }}>
            <option value="">Select product</option>
            {products.map((product) => <option key={product.id} value={product.id}>{product.name} · {product.sku}</option>)}
          </select></td>
          <td><input required aria-label="Requested quantity" type="number" min="0.001" step="0.001" value={item.quantity}
            onChange={(event) => updateLine(index, { quantity: event.target.value })} /></td>
          <td><input required aria-label="Unit purchase price" type="number" min="0" step="0.01" value={item.unitCost}
            onChange={(event) => updateLine(index, { unitCost: event.target.value })} /></td>
          <td><input required aria-label="Line discount" type="number" min="0" step="0.01" value={item.discountAmount}
            onChange={(event) => updateLine(index, { discountAmount: event.target.value })} />
            {invalidDiscount && <small className="form-error">Discount exceeds line subtotal.</small>}</td>
          <td>{line.product ? `${useProductTaxRate ? line.product.taxRate : "0.00"}%` : "—"}</td>
          <td>{money(line.total)}</td>
          <td><button className="small-action" type="button" aria-label="Remove product"
            disabled={items.length <= 1} onClick={() => onChange(items.filter((_value, current) => current !== index))}>Remove</button></td>
        </tr>;
      })}</tbody>
    </SpreadsheetGrid></div>
    <button className="small-action" type="button" disabled={items.length >= 100}
      onClick={() => onChange([...items, emptyPurchaseRequestLine()])}>Add Row</button>
    <div className="enterprise-summary-panel">
      <span>Subtotal <strong>{money(totals.subtotal)}</strong></span>
      <span>Discount <strong>{money(totals.discount)}</strong></span>
      <span>Tax <strong>{money(totals.tax)}</strong></span>
      <span>Estimated total <strong>{money(totals.total)}</strong></span>
    </div>
  </>;
}

export function PurchasesPage({ user, view }: {
  user: User;
  view: "approvals" | "notifications" | "manual-order" | "orders";
}) {
  const query = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const draftParam = Number(searchParams.get("draft"));
  const manualDraftId = view === "manual-order" && Number.isSafeInteger(draftParam) && draftParam > 0
    ? draftParam : null;
  const isAdmin = user.roles.includes("admin");
  const isCashier = user.roles.includes("cashier");
  const canCreateManualOrder = canCreateManualPurchaseOrder(user);
  const canReceive = user.modules?.includes("stock_receiving") === true;
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [manualOrderForm, setManualOrderForm] = useState({ supplierId: "", notes: "" });
  const [manualOrderLines, setManualOrderLines] = useState<ManualOrderLineDraft[]>([
    emptyManualOrderLine(), emptyManualOrderLine(),
  ]);
  const manualOrderTableRef = useRef<HTMLDivElement>(null);
  const loadedManualDraftId = useRef<number | null>(null);
  const [focusManualOrderRow, setFocusManualOrderRow] = useState<number | null>(null);
  const [selectedRequestId, setSelectedRequestId] = useState<number | null>(null);
  const [editingRequestId, setEditingRequestId] = useState<number | null>(null);
  const [editRequestForm, setEditRequestForm] = useState({ supplierId: "", notes: "", adminComment: "" });
  const [editRequestLines, setEditRequestLines] = useState<PurchaseRequestLineDraft[]>([]);
  const [editRequestSnapshot, setEditRequestSnapshot] = useState<{
    form: typeof editRequestForm;
    lines: PurchaseRequestLineDraft[];
  } | null>(null);
  const [approvalComments, setApprovalComments] = useState("");
  const [rejectionReason, setRejectionReason] = useState("");
  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null);
  const [receivingOrderId, setReceivingOrderId] = useState<number | null>(null);
  const [receiptKey, setReceiptKey] = useState("");
  const [receiveQuantities, setReceiveQuantities] = useState<Record<number, string>>({});
  const [receiveBatch, setReceiveBatch] = useState({ batchCode: "", expiryDate: "" });
  const requestDetailId = manualDraftId ?? selectedRequestId;

  const catalogue = useQuery({
    queryKey: ["purchase-request-catalogue"],
    queryFn: async () => (await api.get<{
      suppliers: Array<{ id: number; name: string }>;
      products: PurchaseRequestProduct[];
    }>("/purchase-requests/catalogue")).data,
  });
  const requestList = useQuery({
    queryKey: ["purchase-requests"],
    queryFn: async () => (await api.get<{ requests: PurchaseRequestSummary[] }>("/purchase-requests")).data.requests,
    refetchInterval: 30000,
  });
  const notifications = useQuery({
    queryKey: ["purchase-request-notifications"],
    queryFn: async () => (await api.get<{ notifications: PurchaseRequestNotification[] }>("/purchase-requests/notifications")).data.notifications,
    refetchInterval: 30000,
  });
  const orders = useQuery({
    queryKey: ["purchase-orders"],
    queryFn: async () => (await api.get<{ orders: PurchaseOrderSummary[] }>("/purchase-orders")).data.orders,
  });
  const requestDetail = useQuery({
    queryKey: ["purchase-request", requestDetailId],
    enabled: requestDetailId !== null,
    queryFn: async () => (await api.get<PurchaseRequestDetail>(`/purchase-requests/${requestDetailId}`)).data,
  });
  const orderDetail = useQuery({
    queryKey: ["purchase-order-detail", selectedOrderId],
    enabled: selectedOrderId !== null,
    queryFn: async () => (await api.get<PurchaseOrderDetail>(`/purchase-orders/${selectedOrderId}`)).data,
  });

  const refreshRequests = () => {
    void query.invalidateQueries({ queryKey: ["purchase-requests"] });
    void query.invalidateQueries({ queryKey: ["purchase-request"] });
    void query.invalidateQueries({ queryKey: ["purchase-request-notifications"] });
    void query.invalidateQueries({ queryKey: ["purchase-orders"] });
  };
  const refreshStock = () => {
    void query.invalidateQueries({ queryKey: ["purchase-orders"] });
    void query.invalidateQueries({ queryKey: ["purchase-order-detail"] });
    void query.invalidateQueries({ queryKey: ["purchase-requests"] });
    void query.invalidateQueries({ queryKey: ["purchase-request-notifications"] });
    void query.invalidateQueries({ queryKey: ["inventory"] });
    void query.invalidateQueries({ queryKey: ["inventory-summary"] });
    void query.invalidateQueries({ queryKey: ["inventory-expiry"] });
    void query.invalidateQueries({ queryKey: ["products"] });
    void query.invalidateQueries({ queryKey: ["dashboard"] });
    void query.invalidateQueries({ queryKey: ["reports"] });
  };
  const updateRequest = useMutation({
    mutationFn: () => api.put(`/purchase-requests/${editingRequestId}`, {
      supplierId: editRequestForm.supplierId ? Number(editRequestForm.supplierId) : null,
      notes: editRequestForm.notes,
      adminComment: editRequestForm.adminComment,
      items: editRequestLines.map((item) => ({
        productId: Number(item.productId), quantity: item.quantity, unitCost: item.unitCost,
        discountAmount: item.discountAmount,
      })),
    }),
    onSuccess: () => {
      setNotice(isAdmin ? "Purchase request updated and the requester notified." : "Draft purchase request updated.");
      setEditingRequestId(null);
      setEditRequestSnapshot(null);
      setError("");
      refreshRequests();
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const submitRequest = useMutation({
    mutationFn: (id: number) => api.post(`/purchase-requests/${id}/submit`),
    onSuccess: () => { setNotice("Purchase request submitted for approval."); refreshRequests(); },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const cancelRequest = useMutation({
    mutationFn: (id: number) => api.post(`/purchase-requests/${id}/cancel`),
    onSuccess: () => { setNotice("Purchase request cancelled."); refreshRequests(); },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const approveRequest = useMutation({
    mutationFn: (id: number) => api.post(`/purchase-requests/${id}/approve`, { comments: approvalComments }),
    onSuccess: () => { setNotice("Purchase request approved and official purchase order created."); setApprovalComments(""); refreshRequests(); },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const rejectRequest = useMutation({
    mutationFn: (id: number) => api.post(`/purchase-requests/${id}/reject`, { reason: rejectionReason }),
    onSuccess: () => { setNotice("Purchase request rejected and the cashier notified."); setRejectionReason(""); refreshRequests(); },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const markNotificationRead = useMutation({
    mutationFn: (id: number) => api.patch(`/purchase-requests/notifications/${id}/read`),
    onSuccess: () => void query.invalidateQueries({ queryKey: ["purchase-request-notifications"] }),
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const saveManualOrder = useMutation({
    mutationFn: async (status: "draft" | "pending_approval") => {
      const items = manualOrderLines.filter((item) => item.productId).map((item) => ({
        productId: Number(item.productId), quantity: item.quantity, unitCost: item.unitCost,
      }));
      const payload = {
        supplierId: manualOrderForm.supplierId ? Number(manualOrderForm.supplierId) : null,
        notes: manualOrderForm.notes,
        items,
      };
      if (manualDraftId !== null) {
        const updated = await api.put(`/purchase-requests/${manualDraftId}`, {
          ...payload,
          items: items.map((item) => ({ ...item, discountAmount: "0.00" })),
        });
        if (status === "pending_approval") {
          const submitted = await api.post(`/purchase-requests/${manualDraftId}/submit`);
          return {
            data: {
              ...updated.data, ...submitted.data, id: manualDraftId,
              orderNumber: submitted.data.orderNumber ?? updated.data.requestNumber,
            },
          };
        }
        return { data: { ...updated.data, id: manualDraftId, orderNumber: updated.data.requestNumber } };
      }
      return api.post("/purchase-orders/manual-drafts", { ...payload, status });
    },
    onSuccess: (response, status) => {
      setError("");
      const orderNumber = response.data.orderNumber ?? response.data.requestNumber;
      if (status === "draft") {
        const savedId = Number(response.data.id);
        loadedManualDraftId.current = savedId;
        setSearchParams({ draft: String(savedId) }, { replace: true });
        setNotice(`${orderNumber} saved as a draft.`);
      } else {
        loadedManualDraftId.current = null;
        setSearchParams({}, { replace: true });
        setNotice(`${orderNumber} submitted for administrator approval.`);
        setManualOrderForm({ supplierId: "", notes: "" });
        setManualOrderLines([emptyManualOrderLine(), emptyManualOrderLine()]);
        setFocusManualOrderRow(null);
      }
      refreshRequests();
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const approveOrder = useMutation({
    mutationFn: (id: number) => api.post(`/purchase-orders/${id}/approve`),
    onSuccess: () => { setNotice("Purchase order approved."); void query.invalidateQueries({ queryKey: ["purchase-orders"] }); },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const receive = useMutation({
    mutationFn: (input: {
      id: number; idempotencyKey: string;
      items: Array<{ purchaseOrderItemId: number; quantity: string; batchCode?: string; expiryDate?: string }>;
    }) => api.post(`/purchase-orders/${input.id}/receive`, {
      idempotencyKey: input.idempotencyKey,
      items: input.items,
    }),
    onSuccess: (response) => {
      setError("");
      setNotice(`Goods receipt ${response.data.reference} saved. Inventory has been updated.`);
      setSelectedOrderId(null);
      setReceivingOrderId(null);
      setReceiptKey("");
      setReceiveQuantities({});
      setReceiveBatch({ batchCode: "", expiryDate: "" });
      refreshStock();
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  useEffect(() => {
    if (orderDetail.data && selectedOrderId !== null) {
      setReceiveQuantities(Object.fromEntries(orderDetail.data.items.map((item) => [item.id, ""])));
    }
  }, [orderDetail.data, selectedOrderId]);
  useEffect(() => {
    if (view !== "manual-order") return;
    if (manualDraftId === null) {
      if (loadedManualDraftId.current !== null) {
        loadedManualDraftId.current = null;
        setManualOrderForm({ supplierId: "", notes: "" });
        setManualOrderLines([emptyManualOrderLine(), emptyManualOrderLine()]);
      }
      return;
    }
    const detail = requestDetail.data;
    if (!detail || loadedManualDraftId.current === manualDraftId) return;
    if (detail.request.requestType !== "manual_order" || detail.request.status !== "draft"
      || (!isAdmin && detail.request.requestedBy !== user.id)) {
      setError("That manual order draft is unavailable or has already been submitted.");
      setSearchParams({}, { replace: true });
      return;
    }
    setManualOrderForm({
      supplierId: detail.request.supplierId === null ? "" : String(detail.request.supplierId),
      notes: detail.request.notes ?? "",
    });
    setManualOrderLines(detail.items.map((item) => ({
      productId: item.productId === null ? "" : String(item.productId),
      productSearch: item.productId === null ? "" : `${item.name} · ${item.sku}`,
      quantity: item.quantity,
      unitCost: item.unitCost,
    })));
    loadedManualDraftId.current = manualDraftId;
  }, [view, manualDraftId, requestDetail.data, isAdmin, user.id, setSearchParams]);
  useEffect(() => {
    if (focusManualOrderRow === null) return;
    manualOrderTableRef.current
      ?.querySelector<HTMLInputElement>(`[data-row="${focusManualOrderRow}"][data-col="product"]`)
      ?.focus();
    setFocusManualOrderRow(null);
  }, [focusManualOrderRow, manualOrderLines]);

  const beginRequestEdit = (detail: PurchaseRequestDetail) => {
    setSelectedRequestId(detail.request.id);
    setEditingRequestId(detail.request.id);
    const form = { supplierId: detail.request.supplierId === null ? "" : String(detail.request.supplierId), notes: detail.request.notes ?? "", adminComment: "" };
    const lines = detail.items.map((item) => ({
      productId: item.productId === null ? "" : String(item.productId),
      quantity: item.quantity, unitCost: item.unitCost, discountAmount: item.discountAmount,
    }));
    setEditRequestForm(form);
    setEditRequestLines(lines);
    setEditRequestSnapshot({ form, lines });
    setError("");
    setNotice("");
  };
  const cancelRequestEdit = () => {
    if (updateRequest.isPending) return;
    if (editRequestSnapshot && (JSON.stringify(editRequestForm) !== JSON.stringify(editRequestSnapshot.form)
      || JSON.stringify(editRequestLines) !== JSON.stringify(editRequestSnapshot.lines))
      && !window.confirm("Discard your unsaved changes?")) return;
    setEditingRequestId(null);
    setEditRequestSnapshot(null);
    setError("");
  };
  const updateManualOrderLine = (index: number, changes: Partial<ManualOrderLineDraft>) => {
    setManualOrderLines((current) => current.map((line, currentIndex) =>
      currentIndex === index ? { ...line, ...changes } : line));
    setError("");
  };
  const selectManualOrderProduct = (index: number, productSearch: string) => {
    const product = catalogueProducts.find((item) => manualOrderProductLabel(item) === productSearch);
    if (product && manualOrderLines.some((line, currentIndex) =>
      currentIndex !== index && line.productId === String(product.id))) {
      updateManualOrderLine(index, { productId: "", productSearch, unitCost: "0.00" });
      setError("This product is already in the order. Edit its existing row instead.");
      return;
    }
    updateManualOrderLine(index, {
      productId: product ? String(product.id) : "",
      productSearch,
      unitCost: product?.purchasePrice && Number(product.purchasePrice) > 0 ? product.purchasePrice : "0.00",
    });
  };
  const addManualOrderRow = () => {
    if (manualOrderLines.length >= 100) return;
    const rowIndex = manualOrderLines.length;
    setManualOrderLines([...manualOrderLines, emptyManualOrderLine()]);
    setFocusManualOrderRow(rowIndex);
    setError("");
  };
  const clearManualOrder = () => {
    setManualOrderForm({ supplierId: "", notes: "" });
    setManualOrderLines([emptyManualOrderLine(), emptyManualOrderLine()]);
    loadedManualDraftId.current = null;
    setSearchParams({}, { replace: true });
    setFocusManualOrderRow(0);
    setError("");
    setNotice("");
  };
  const validateManualOrder = () => {
    const selectedLines = manualOrderLines.filter((item) => item.productId);
    if (!selectedLines.length || manualOrderLines.some((item) => item.productSearch && !item.productId)) {
      setError("Select a product from the list for each started row.");
      return false;
    }
    if (new Set(selectedLines.map((item) => item.productId)).size !== selectedLines.length) {
      setError("A product may only appear once in the order.");
      return false;
    }
    if (selectedLines.some((item) => {
      const quantity = Number(item.quantity);
      const unitCost = Number(item.unitCost);
      return !Number.isFinite(quantity) || quantity <= 0
        || !Number.isFinite(unitCost) || unitCost <= 0;
    })) {
      setError("Enter quantities and unit costs greater than zero for each selected product.");
      return false;
    }
    setError("");
    return true;
  };
  const selectedManualOrderLines = manualOrderLines.filter((item) => item.productId);
  const manualOrderProductCount = new Set(selectedManualOrderLines.map((item) => item.productId)).size;
  const manualOrderQuantity = selectedManualOrderLines.reduce((total, item) => {
    const quantity = Number(item.quantity);
    return total + (Number.isFinite(quantity) ? quantity : 0);
  }, 0);
  const manualOrderTotal = roundPurchaseMoney(selectedManualOrderLines.reduce(
    (total, item) => total + Number(item.quantity) * Number(item.unitCost),
    0,
  ));
  const submitReceipt = () => {
    const detail = orderDetail.data;
    if (!detail) return;
    const items: Array<{
      purchaseOrderItemId: number; quantity: string; batchCode?: string; expiryDate?: string;
    }> = [];
    for (const item of detail.items) {
      const rawQuantity = receiveQuantities[item.id]?.trim() ?? "";
      const quantity = rawQuantity === "" ? 0 : Number(rawQuantity);
      const outstanding = Number(item.quantityOrdered) - Number(item.quantityReceived);
      if (!Number.isFinite(quantity) || quantity < 0 || quantity > outstanding) {
        setError("Enter a valid non-negative quantity no greater than the outstanding quantity for each product.");
        return;
      }
      if (quantity > 0) {
        items.push({
          purchaseOrderItemId: item.id,
          quantity: rawQuantity,
          batchCode: receiveBatch.batchCode || undefined,
          expiryDate: receiveBatch.expiryDate || undefined,
        });
      }
    }
    if (!items.length) {
      setError("Enter at least one quantity received.");
      return;
    }
    setError("");
    receive.mutate({
      id: detail.order.id,
      idempotencyKey: receiptKey || createUuid(),
      items,
    });
  };
  const requestRows = (requestList.data ?? []).filter((request) =>
    !isAdmin || request.requestType !== "manual_order" || request.status !== "draft");
  const openNotifications = (notifications.data ?? []).filter((item) => !item.readAt);
  const catalogueSuppliers = catalogue.data?.suppliers ?? [];
  const catalogueProducts = catalogue.data?.products ?? [];
  const selectedRequest = requestDetail.data;
  const selectedOrder = orderDetail.data;
  const receivingTotals = selectedOrder?.items.reduce((totals, item) => {
    const ordered = Number(item.quantityOrdered);
    const previouslyReceived = Number(item.quantityReceived);
    const rawQuantity = receiveQuantities[item.id]?.trim() ?? "";
    const entered = rawQuantity === "" ? 0 : Number(rawQuantity);
    const receivingNow = Number.isFinite(entered) && entered > 0 ? entered : 0;
    return {
      ordered: totals.ordered + ordered,
      previouslyReceived: totals.previouslyReceived + previouslyReceived,
      receivingNow: totals.receivingNow + receivingNow,
      remaining: totals.remaining + Math.max(0, ordered - previouslyReceived - receivingNow),
    };
  }, { ordered: 0, previouslyReceived: 0, receivingNow: 0, remaining: 0 });
  const closeReceivingModal = () => {
    if (receive.isPending) return;
    const hasChanges = Boolean(receiveBatch.batchCode || receiveBatch.expiryDate)
      || Object.values(receiveQuantities).some((quantity) => quantity.trim());
    if (hasChanges && !window.confirm("Discard the quantities entered for this goods receipt?")) return;
    setReceivingOrderId(null);
    setReceiptKey("");
    setError("");
  };
  const openReceivingModal = () => {
    if (!selectedOrder) return;
    setReceiveQuantities(Object.fromEntries(selectedOrder.items.map((item) => [item.id, ""])));
    setReceiveBatch({ batchCode: "", expiryDate: "" });
    setReceiptKey(createUuid());
    setError("");
    setReceivingOrderId(selectedOrder.order.id);
  };
  const selectedRequestSummary = requestRows.find((request) => request.id === selectedRequestId);
  const canEditRequest = (request: PurchaseRequestSummary) => request.requestType === "manual_order" && request.status === "draft"
    ? request.requestedBy === user.id && user.roles.some((role) => ["admin", "cashier", "manager", "procurement_officer"].includes(role))
    : isAdmin
      ? ["draft", "pending_approval", "approved", "ordered", "partially_received"].includes(request.status)
      : isCashier && request.status === "draft";
  const closeRequestDetails = () => {
    if (approveRequest.isPending || rejectRequest.isPending) return;
    if ((approvalComments.trim() || rejectionReason.trim())
      && !window.confirm("Discard your unsaved review comments?")) return;
    setSelectedRequestId(null);
    setEditingRequestId(null);
    setApprovalComments("");
    setRejectionReason("");
    setError("");
  };
  const pageTitle = {
    approvals: "Purchase Approvals",
    notifications: "Notifications",
    "manual-order": "Create Manual Draft Order",
    orders: "Purchase Orders",
  }[view];

  return <section className="page-content operations-page">
    <PageHeader eyebrow="PURCHASING" title={pageTitle} detail="Manage purchase requests, order approvals, supplier orders, and stock receiving." />
    {notice && <div role="status" className="success-banner">{notice}</div>}
    {error && editingRequestId === null && selectedRequestId === null && selectedOrderId === null
      && <ErrorBanner message={error} onRetry={() => setError("")} />}
    {(catalogue.isError || requestList.isError || orders.isError || notifications.isError
      || (manualDraftId !== null && requestDetail.isError)) && <ErrorBanner
      message={getErrorMessage(catalogue.error ?? requestList.error ?? orders.error ?? notifications.error ?? requestDetail.error)}
      onRetry={() => {
        void catalogue.refetch(); void requestList.refetch(); void orders.refetch(); void notifications.refetch();
        if (manualDraftId !== null) void requestDetail.refetch();
      }} />}

    {view === "approvals" && <>
    <section className="panel operation-table-panel">
      <div className="panel-heading"><div><div className="eyebrow">{isAdmin ? "ADMINISTRATOR QUEUE" : "CASHIER DASHBOARD"}</div>
        <h2>{isAdmin ? "Purchase Approvals" : "My Purchase Orders"}</h2></div><span className="count-badge">{requestRows.length}</span></div>
      {requestList.isPending ? <LoadingRows /> : requestRows.length ? <div className="product-table-wrap"><table className="product-table">
        <thead><tr>{isAdmin && <th>SUBMITTED BY</th>}<th>REQUEST / ORDER</th><th>SUPPLIER</th><th>PRODUCTS</th><th>QUANTITY</th><th>SUBTOTAL</th><th>DISCOUNT</th><th>TAX</th><th>TOTAL</th><th>SUBMITTED</th><th>STATUS</th><th>ACTION</th></tr></thead>
        <tbody>{requestRows.map((request) => <tr key={request.id}>
          {isAdmin && <td>{request.requester}</td>}
          <td className="sku-cell">{request.requestNumber}</td><td className="stock-cell">{request.supplier ?? "—"}</td>
          <td>{request.itemCount}</td><td>{Number(request.requestedQuantity).toFixed(3)}</td>
          <td>{money(request.subtotal)}</td><td>{money(request.discount)}</td><td>{money(request.tax)}</td><td>{money(request.total)}</td>
          <td>{request.submittedAt ? new Date(request.submittedAt).toLocaleString("en-KE") : "Draft"}</td>
          <td><span className={`enterprise-status ${request.status === "rejected" || request.status === "cancelled" ? "danger" : ["fully_received", "approved", "ordered"].includes(request.status) ? "success" : "warning"}`}>
            {request.status.replaceAll("_", " ").toUpperCase()}</span></td>
          <td className="row-actions">
            <button className="small-action" type="button" onClick={() => {
              setSelectedRequestId(request.id);
              setEditingRequestId(null);
              setApprovalComments("");
              setRejectionReason("");
              setError("");
            }}>View</button>
            {canEditRequest(request) && <button className="small-action" type="button" onClick={async () => {
              try {
                const detail = (await api.get<PurchaseRequestDetail>(`/purchase-requests/${request.id}`)).data;
                beginRequestEdit(detail);
              } catch (reason) { setError(getErrorMessage(reason)); }
            }}>Edit</button>}
            {isAdmin && user.id !== request.requestedBy && request.status === "pending_approval" && <>
              <button className="small-action" type="button" disabled={approveRequest.isPending}
                onClick={() => {
                  if (window.confirm(`Approve ${request.requestNumber} and make its purchase order available for receiving?`)) {
                    approveRequest.mutate(request.id);
                  }
                }}>Approve</button>
              <button className="small-action" type="button" onClick={() => {
                setSelectedRequestId(request.id);
                setApprovalComments("");
                setRejectionReason("");
                setError("");
              }}>Reject</button>
            </>}
            {isCashier && request.requestedBy === user.id && request.status === "draft" && <button className="small-action"
              type="button" disabled={submitRequest.isPending} onClick={() => submitRequest.mutate(request.id)}>Submit</button>}
            {((isCashier && request.requestedBy === user.id && ["draft", "pending_approval"].includes(request.status))
              || (isAdmin && ["approved", "ordered"].includes(request.status)))
              && <button className="small-action" type="button" disabled={cancelRequest.isPending}
                onClick={() => cancelRequest.mutate(request.id)}>Cancel</button>}
          </td>
        </tr>)}</tbody>
      </table></div> : <EmptyState title={isAdmin ? "No purchase requests awaiting review" : "No purchase orders yet"} detail={isAdmin ? "New cashier submissions will appear here." : "Create a manual draft order, then submit it for approval."} />}
    </section>

    {selectedRequestId !== null && <RecordEditModal
      title={selectedRequest?.request.requestNumber ?? selectedRequestSummary?.requestNumber ?? "Purchase request"}
      closeDisabled={approveRequest.isPending || rejectRequest.isPending}
      onRequestClose={closeRequestDetails}
      actions={<button className="button button-light" type="button" onClick={closeRequestDetails}
        disabled={approveRequest.isPending || rejectRequest.isPending}>Close</button>}
    >
      {error && <ErrorBanner message={error} onRetry={() => setError("")} />}
      <section className="panel operation-table-panel">
      <div className="eyebrow">REQUEST DETAILS</div>
      {requestDetail.isPending ? <LoadingRows /> : requestDetail.isError ? <ErrorBanner message={getErrorMessage(requestDetail.error)} onRetry={() => void requestDetail.refetch()} /> : selectedRequest && <>
        <p>{selectedRequest.request.requestType === "manual_order" ? "Manual order" : "Purchase request"} ·
          {selectedRequest.request.supplier ?? "No supplier"} · Submitted by {selectedRequest.request.requester} ·
          {selectedRequest.request.notes || "No additional notes"}</p>
        {selectedRequest.request.rejectionReason && <div className="error-banner">Rejection reason: {selectedRequest.request.rejectionReason}</div>}
        {selectedRequest.request.adminComments && <p>Administrator comments: {selectedRequest.request.adminComments}</p>}
        <div className="product-table-wrap"><table className="product-table">
          <thead><tr><th>PRODUCT</th><th>QUANTITY</th><th>UNIT PRICE</th><th>SUBTOTAL</th><th>DISCOUNT</th><th>TAX RATE</th><th>TAX</th><th>TOTAL</th></tr></thead>
          <tbody>{selectedRequest.items.map((item) => <tr key={item.id}>
            <td>{item.name} · {item.sku}</td><td>{Number(item.quantity).toFixed(3)} {item.unit}</td><td>{money(item.unitCost)}</td>
            <td>{money(item.subtotal)}</td><td>{money(item.discountAmount)}</td><td>{item.taxRate}%</td><td>{money(item.taxAmount)}</td><td>{money(item.total)}</td>
          </tr>)}</tbody>
        </table></div>
        <p>Subtotal {money(selectedRequest.request.subtotal)} · Discount {money(selectedRequest.request.discount)} · Tax {money(selectedRequest.request.tax)} · Grand total <strong>{money(selectedRequest.request.total)}</strong></p>
        {isAdmin && user.id !== selectedRequest.request.requestedBy && selectedRequest.request.status === "pending_approval" && <>
          <label>Approval comments<input value={approvalComments} onChange={(event) => setApprovalComments(event.target.value)} maxLength={1000} /></label>
          <label>Rejection reason<input value={rejectionReason} onChange={(event) => setRejectionReason(event.target.value)} minLength={3} maxLength={1000} /></label>
          <div className="row-actions">
            <button className="button button-dark" type="button" disabled={approveRequest.isPending}
              onClick={() => {
                if (window.confirm(`Approve ${selectedRequest.request.requestNumber} and make it available for receiving?`)) {
                  approveRequest.mutate(selectedRequest.request.id);
                }
              }}>Approve order</button>
            <button className="button button-light" type="button" disabled={rejectRequest.isPending || rejectionReason.trim().length < 3}
              onClick={() => {
                if (window.confirm(`Reject ${selectedRequest.request.requestNumber}? The cashier will see this reason.`)) {
                  rejectRequest.mutate(selectedRequest.request.id);
                }
              }}>Reject request</button>
          </div>
        </>}
      </>}
      </section>
    </RecordEditModal>}

    {editingRequestId !== null && <RecordEditModal
      title="Edit purchase request"
      closeDisabled={updateRequest.isPending}
      onRequestClose={cancelRequestEdit}
      actions={<>
        <button className="button button-light" type="button" onClick={cancelRequestEdit} disabled={updateRequest.isPending}>Cancel</button>
        <button className="button button-dark" type="submit" form="purchase-request-edit-form" disabled={updateRequest.isPending}>
          {updateRequest.isPending ? "Saving…" : "Save Changes"}
        </button>
      </>}
    >
      {error && <ErrorBanner message={error} onRetry={() => setError("")} />}
      <form id="purchase-request-edit-form" className="operation-form" onSubmit={(event) => { event.preventDefault(); updateRequest.mutate(); }}>
        <label>Supplier{selectedRequest?.request.requestType !== "manual_order" && " (required)"}<select
          required={selectedRequest?.request.requestType !== "manual_order"}
          value={editRequestForm.supplierId} onChange={(event) => setEditRequestForm({ ...editRequestForm, supplierId: event.target.value })}>
          <option value="">No supplier</option>{catalogueSuppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
        </select></label>
        <label>Additional notes<textarea rows={2} maxLength={1000} value={editRequestForm.notes}
          onChange={(event) => setEditRequestForm({ ...editRequestForm, notes: event.target.value })} /></label>
        {isAdmin && <label>Administrator comment<input maxLength={1000} value={editRequestForm.adminComment}
          onChange={(event) => setEditRequestForm({ ...editRequestForm, adminComment: event.target.value })} /></label>}
        <PurchaseRequestLineEditor
          items={editRequestLines}
          products={catalogueProducts}
          onChange={setEditRequestLines}
          useProductTaxRate={selectedRequest?.request.requestType !== "manual_order"}
        />
      </form>
    </RecordEditModal>}

    </>}

    {view === "notifications" && <section className="panel operation-table-panel">
      <div className="panel-heading"><div><div className="eyebrow">PURCHASE UPDATES</div><h2>Notifications</h2></div><span className="count-badge">{openNotifications.length}</span></div>
      {notifications.isPending ? <LoadingRows /> : notifications.data?.length ? <div className="product-table-wrap"><table className="product-table">
        <thead><tr><th>MESSAGE</th><th>ORDER / REQUEST</th><th>DATE &amp; TIME</th><th>ACTION</th></tr></thead>
        <tbody>{notifications.data.map((item) => <tr key={item.id}>
          <td>{item.message}</td><td>{item.requestNumber}</td><td>{new Date(item.createdAt).toLocaleString("en-KE")}</td>
          <td>{item.readAt ? "Read" : <button className="small-action" type="button" disabled={markNotificationRead.isPending}
            onClick={() => markNotificationRead.mutate(item.id)}>Mark read</button>}</td>
        </tr>)}</tbody>
      </table></div> : <EmptyState title="No purchase updates" detail="Request and receiving notifications will appear here." />}
    </section>}

    {view === "manual-order" && canCreateManualOrder && <section className="panel operation-form-panel">
      <div className="panel-heading">
        <div><div className="eyebrow">{manualDraftId === null ? "NEW ORDER" : "EDIT DRAFT"}</div><h2>Create a manual draft order</h2></div>
        <span className="pending-pill">{manualDraftId === null ? "Save as draft or submit for approval" : "Changes are saved to this draft"}</span>
      </div>
      {manualDraftId !== null && requestDetail.isPending ? <LoadingRows />
        : manualDraftId !== null && requestDetail.isError ? <div className="empty-state">
          <strong>Saved draft unavailable</strong><span>Retry loading it or start a new order.</span>
          <button className="button button-light" type="button" onClick={clearManualOrder}>Start new order</button>
        </div>
        : <form className="operation-form" onSubmit={(event) => {
        event.preventDefault();
        if (validateManualOrder()) saveManualOrder.mutate("pending_approval");
      }}>
        <label>Supplier (optional)<select value={manualOrderForm.supplierId}
          onChange={(event) => setManualOrderForm({ ...manualOrderForm, supplierId: event.target.value })}>
          <option value="">No supplier</option>
          {catalogueSuppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
        </select></label>
        <label>Order Notes<textarea maxLength={1000} value={manualOrderForm.notes}
          onChange={(event) => setManualOrderForm({ ...manualOrderForm, notes: event.target.value })} placeholder="Optional order notes" /></label>
        <div className="product-table-wrap spreadsheet-grid-wrap manual-order-table" ref={manualOrderTableRef}>
          <SpreadsheetGrid className="manual-order-grid" onAddRow={addManualOrderRow}>
            <thead><tr><th>No.</th><th>Product</th><th>Quantity</th><th>Unit Cost (KES)</th><th>Supplier</th><th>Total</th><th>Action</th></tr></thead>
            <tbody>{manualOrderLines.map((item, index) => {
              const quantity = Number(item.quantity);
              const unitCost = Number(item.unitCost);
              const rowTotal = Number.isFinite(quantity) && Number.isFinite(unitCost)
                ? roundPurchaseMoney(quantity * unitCost) : 0;
              return <tr key={`manual-order-row-${index}`}>
                <td>{index + 1}</td>
                <td><input aria-label={`Product for row ${index + 1}`} type="text" list="manual-order-product-list"
                  autoComplete="off" placeholder="Select or search product" value={item.productSearch}
                  data-row={index} data-col="product"
                  onChange={(event) => selectManualOrderProduct(index, event.target.value)} />
                </td>
                <td><input aria-label={`Quantity for row ${index + 1}`} type="number" min="0.001" step="0.001"
                  value={item.quantity} data-row={index} data-col="quantity"
                  onChange={(event) => updateManualOrderLine(index, { quantity: event.target.value })} /></td>
                <td><input aria-label={`Unit cost for row ${index + 1}`} type="number" min="0.01" step="0.01"
                  value={item.unitCost} data-row={index} data-col="unitCost"
                  onChange={(event) => updateManualOrderLine(index, { unitCost: event.target.value })} /></td>
                <td>{catalogueSuppliers.find((supplier) => String(supplier.id) === manualOrderForm.supplierId)?.name ?? "—"}</td>
                <td>{money(rowTotal)}</td>
                <td><button className="small-action" type="button" aria-label={`Remove row ${index + 1}`}
                  onClick={() => {
                    setManualOrderLines((current) => current.filter((_line, current) => current !== index));
                    setError("");
                  }}>Remove</button></td>
              </tr>;
            })}</tbody>
            <tfoot><tr className="manual-order-grand-total">
              <td /><td /><td /><td />
              <th>Grand Total</th>
              <th>{money(manualOrderTotal)}</th>
              <td />
            </tr></tfoot>
          </SpreadsheetGrid>
        </div>
        <datalist id="manual-order-product-list">
          {catalogueProducts.map((product) => <option key={product.id} value={manualOrderProductLabel(product)} />)}
        </datalist>
        <div className="manual-order-summary">
          <div><span>Different products</span><strong>{manualOrderProductCount}</strong></div>
          <div><span>Total quantity</span><strong>{manualOrderQuantity.toLocaleString("en-KE", { maximumFractionDigits: 3 })}</strong></div>
          <div><span>Grand Total (KES)</span><strong>{money(manualOrderTotal)}</strong></div>
        </div>
        <div className="manual-order-actions">
          <button className="button button-light" type="button" onClick={addManualOrderRow}
            disabled={saveManualOrder.isPending || manualOrderLines.length >= 100}>Add Item</button>
          <button className="button button-light" type="button" onClick={clearManualOrder} disabled={saveManualOrder.isPending}>Clear Order</button>
          <button className="button button-light" type="button" disabled={saveManualOrder.isPending || catalogue.isPending}
            onClick={() => { if (validateManualOrder()) saveManualOrder.mutate("draft"); }}>
            {saveManualOrder.isPending ? "Saving…" : manualDraftId === null ? "Save Draft" : "Update Draft"}
          </button>
          <button className="button button-dark" type="submit" disabled={saveManualOrder.isPending || catalogue.isPending}>
            {saveManualOrder.isPending ? "Submitting…" : "Submit for Approval"}
          </button>
        </div>
      </form>}
    </section>}

    {view === "orders" && <>
      <section className="panel operation-table-panel">
        <div className="panel-heading"><div><div className="eyebrow">ORDER HISTORY</div><h2>Purchase orders</h2></div></div>
        {orders.isPending ? <LoadingRows /> : <div className="product-table-wrap purchase-orders-table-wrap"><table className="product-table">
          <thead><tr><th>ORDER</th><th>SUPPLIER</th><th>CASHIER</th><th>PRODUCTS</th><th>TOTAL QUANTITY</th><th>TOTAL AMOUNT</th><th>ORDER DATE</th><th>APPROVAL STATUS</th><th>RECEIVING STATUS</th><th>ACTION</th></tr></thead>
          <tbody>{orders.data?.map((order) => {
            const approvalStatus = order.status === "pending_approval" ? "Pending Approval"
              : order.status === "rejected" ? "Rejected"
                : order.status === "draft" ? "Draft"
                  : ["approved", "ordered", "partially_received", "fully_received", "received"].includes(order.status) ? "Approved" : order.status;
            const receivingStatus = ["fully_received", "received"].includes(order.status) ? "Fully Received"
              : order.status === "partially_received" ? "Partially Received"
                : ["approved", "ordered"].includes(order.status) ? "Approved – Awaiting Receipt" : "—";
            return <tr key={order.id}>
              <td className="sku-cell">{order.orderNumber}</td><td>{order.supplier ?? "—"}</td><td>{order.createdBy}</td>
              <td>{order.itemCount}</td><td>{Number(order.orderedQuantity).toFixed(3)}</td><td>{money(order.totalAmount)}</td>
              <td>{new Date(order.createdAt).toLocaleString("en-KE")}</td><td>{approvalStatus}</td><td>{receivingStatus}</td>
              <td className="row-actions">
                <button className="small-action" type="button" onClick={() => {
                  setSelectedOrderId(order.id);
                  setReceivingOrderId(null);
                }}>View</button>
                {order.status === "draft" && user.roles.some((role) => ["admin", "manager"].includes(role)) && <button className="small-action"
                  type="button" onClick={() => {
                    if (window.confirm(`Approve purchase order ${order.orderNumber}?`)) approveOrder.mutate(order.id);
                  }} disabled={approveOrder.isPending}>Approve</button>}
                {canReceive && ["approved", "ordered", "partially_received"].includes(order.status) && <button className="small-action" type="button"
                  onClick={() => {
                    setSelectedOrderId(order.id);
                    setReceivingOrderId(null);
                    setError("");
                  }} disabled={receive.isPending}>Receive goods</button>}
              </td>
            </tr>;
          })}</tbody>
        </table>{!orders.data?.length && <EmptyState title="No purchase orders" detail="Submitted and approved orders will appear here." />}</div>}
      </section>

      {selectedOrderId !== null && <RecordEditModal
        title={selectedOrder?.order.orderNumber ?? "Purchase order"}
        onRequestClose={() => setSelectedOrderId(null)}
        actions={<button className="button button-light" type="button" onClick={() => setSelectedOrderId(null)}>Close</button>}
      >
        {error && <ErrorBanner message={error} onRetry={() => setError("")} />}
        <section className="panel operation-form-panel">
        <div className="eyebrow">ORDER DETAILS</div>
        {orderDetail.isPending ? <LoadingRows /> : orderDetail.isError ? <ErrorBanner message={getErrorMessage(orderDetail.error)} onRetry={() => void orderDetail.refetch()} /> : selectedOrder && <>
          <p>Supplier: {selectedOrder.order.supplier ?? "—"} · Created by: {selectedOrder.order.createdBy} ·
            Order date: {new Date(selectedOrder.order.createdAt).toLocaleString("en-KE")} · Total: {money(selectedOrder.order.totalAmount)}</p>
          {selectedOrder.order.notes && <p>{selectedOrder.order.notes}</p>}
          <div className="product-table-wrap purchase-orders-table-wrap"><table className="product-table">
            <thead><tr><th>PRODUCT</th><th>ORDERED</th><th>RECEIVED</th><th>OUTSTANDING</th><th>UNIT COST</th><th>ORDERED VALUE</th></tr></thead>
            <tbody>{selectedOrder.items.map((item) => {
              const outstanding = Number(item.quantityOrdered) - Number(item.quantityReceived);
              return <tr key={item.id}><td>{item.name} · {item.sku}</td><td>{Number(item.quantityOrdered).toFixed(3)}</td>
                <td>{Number(item.quantityReceived).toFixed(3)}</td><td>{outstanding.toFixed(3)}</td><td>{money(item.unitCost)}</td>
                <td>{money(roundPurchaseMoney(Number(item.quantityOrdered) * Number(item.unitCost)))}</td>
              </tr>;
            })}</tbody>
            <tfoot><tr className="purchase-orders-grand-total">
              <th colSpan={5}>Grand Total</th><th>{money(selectedOrder.order.totalAmount)}</th>
            </tr></tfoot>
          </table></div>
          {!!selectedOrder.receipts.length && <div className="purchase-receipt-history">
            <h3>Receiving history</h3>
            <div className="product-table-wrap purchase-orders-table-wrap"><table className="product-table">
              <thead><tr><th>RECEIPT</th><th>RECEIVED DATE</th><th>RECEIVED BY</th><th>PRODUCT QUANTITIES</th></tr></thead>
              <tbody>{selectedOrder.receipts.map((receipt) => <tr key={receipt.id}>
                <td>{receipt.reference ?? `Receipt ${receipt.id}`}</td>
                <td>{new Date(receipt.receivedAt).toLocaleString("en-KE")}</td>
                <td>{receipt.receivedBy}</td>
                <td>{receipt.items.map((item) => `${item.product}: ${Number(item.quantity).toFixed(3)}`).join(", ")}</td>
              </tr>)}</tbody>
            </table></div>
          </div>}
          {canReceive && ["approved", "ordered", "partially_received"].includes(selectedOrder.order.status) && <button className="button button-dark"
            type="button" onClick={openReceivingModal}>Confirm Goods Received</button>}
        </>}
        </section>
      </RecordEditModal>}

      {selectedOrderId !== null && receivingOrderId === selectedOrderId && selectedOrder && <RecordEditModal
        title={`Goods receiving · ${selectedOrder.order.orderNumber}`}
        closeDisabled={receive.isPending}
        onRequestClose={closeReceivingModal}
        className="purchase-receiving-modal"
        actions={<>
          <button className="button button-light" type="button" disabled={receive.isPending} onClick={closeReceivingModal}>Cancel</button>
          <button className="button button-dark" type="button" disabled={receive.isPending} onClick={submitReceipt}>
            {receive.isPending ? "Saving receipt…" : "Confirm Goods Received"}
          </button>
        </>}
      >
          <div className="purchase-receiving-heading">
            <div><div className="eyebrow">GOODS RECEIVING</div></div>
            <span className="pending-pill">Received by {user.name}</span>
          </div>
          <p className="purchase-receiving-meta">Supplier: {selectedOrder.order.supplier ?? "—"} · Receiving date: {new Date().toLocaleString("en-KE")}</p>
          <div className="receive-batch-fields">
            <label>Batch / lot code<input value={receiveBatch.batchCode} onChange={(event) => setReceiveBatch({ ...receiveBatch, batchCode: event.target.value })} placeholder="Optional" /></label>
            <label>Expiry date<input type="date" value={receiveBatch.expiryDate} onChange={(event) => setReceiveBatch({ ...receiveBatch, expiryDate: event.target.value })} /></label>
          </div>
          <div className="product-table-wrap spreadsheet-grid-wrap purchase-receiving-grid-wrap">
            <SpreadsheetGrid className="purchase-receiving-grid">
              <thead><tr><th>No.</th><th>Product</th><th>Ordered Qty</th><th>Previously Received</th><th>Outstanding Qty</th><th>Received Now</th></tr></thead>
              <tbody>{selectedOrder.items.map((item, index) => {
                const outstanding = Number(item.quantityOrdered) - Number(item.quantityReceived);
                return <tr key={item.id}>
                  <td>{index + 1}</td><td>{item.name} · {item.sku}</td>
                  <td>{Number(item.quantityOrdered).toFixed(3)}</td><td>{Number(item.quantityReceived).toFixed(3)}</td>
                  <td>{outstanding.toFixed(3)}</td>
                  <td><input aria-label={`Quantity received for ${item.name}`} type="number" min="0" max={outstanding} step="0.001"
                    value={receiveQuantities[item.id] ?? ""} disabled={receive.isPending}
                    onChange={(event) => setReceiveQuantities((current) => ({ ...current, [item.id]: event.target.value }))} /></td>
                </tr>;
              })}</tbody>
              <tfoot><tr className="purchase-orders-grand-total"><th colSpan={2}>Total Quantity</th>
                <th>{receivingTotals?.ordered.toFixed(3) ?? "0.000"}</th>
                <th>{receivingTotals?.previouslyReceived.toFixed(3) ?? "0.000"}</th>
                <th>{receivingTotals ? (receivingTotals.remaining + receivingTotals.receivingNow).toFixed(3) : "0.000"}</th>
                <th>{receivingTotals?.receivingNow.toFixed(3) ?? "0.000"}</th>
              </tr></tfoot>
            </SpreadsheetGrid>
          </div>
          <div className="purchase-receiving-summary">
            <div><span>Products in order</span><strong>{selectedOrder.items.length}</strong></div>
            <div><span>Ordered</span><strong>{receivingTotals?.ordered.toFixed(3) ?? "0.000"}</strong></div>
            <div><span>Previously received</span><strong>{receivingTotals?.previouslyReceived.toFixed(3) ?? "0.000"}</strong></div>
            <div><span>Receiving now</span><strong>{receivingTotals?.receivingNow.toFixed(3) ?? "0.000"}</strong></div>
            <div><span>Outstanding after receipt</span><strong>{receivingTotals?.remaining.toFixed(3) ?? "0.000"}</strong></div>
          </div>
          {error && <p className="purchase-receiving-error" role="alert">{error}</p>}
      </RecordEditModal>}
    </>}
  </section>;
}
