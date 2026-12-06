import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Search, ShieldCheck, RefreshCw, Smartphone, Trash2 } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { api, getErrorMessage, type User } from "../../api";
import { type SaleReceipt } from "../../thermal-printer";
import { RecordModal as RecordEditModal } from "../../RecordModal";
import { EmptyState, ErrorBanner, LoadingRows, ReceiptDialog, money } from "../../shared";

function EnterpriseTable({ columns, rows }: { columns: string[]; rows: Array<Array<ReactNode>> }) {
  return <div className="enterprise-table-wrap"><table className="enterprise-table">
    <thead><tr>{columns.map((column) => <th key={column}>{column}</th>)}</tr></thead>
    <tbody>{rows.map((row, index) => <tr key={index}>{row.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}</tr>)}</tbody>
  </table></div>;
}

function EnterprisePageShell({ title, eyebrow, actions, children }: { title: string; eyebrow: string; actions?: ReactNode; children: ReactNode }) {
  return <section className="page-content enterprise-page">
    <div className="page-heading"><div><div className="eyebrow"><span className="eyebrow-dot" /> {eyebrow}</div><h1>{title}</h1></div>{actions}</div>
    {children}
  </section>;
}

export function BranchesPage() {
  type Branch = {
    id: number;
    name: string;
    code: string;
    address: string | null;
    phone: string | null;
    email: string | null;
    timezone: string;
    isActive: boolean;
    allowNegativeStock: boolean;
  };
  type BranchForm = {
    name: string;
    code: string;
    address: string;
    phone: string;
    email: string;
    timezone: string;
    isActive: boolean;
    allowNegativeStock: boolean;
  };
  const queryClient = useQueryClient();
  const [formError, setFormError] = useState("");
  const [success, setSuccess] = useState("");
  const [creating, setCreating] = useState(false);
  const [createValues, setCreateValues] = useState({ name: "", code: "", address: "", phone: "", email: "" });
  const [editError, setEditError] = useState("");
  const [editingBranch, setEditingBranch] = useState<Branch | null>(null);
  const [editValues, setEditValues] = useState<BranchForm | null>(null);
  const [editSnapshot, setEditSnapshot] = useState("");
  const createDirty = Object.values(createValues).some(Boolean);
  const branches = useQuery({
    queryKey: ["branches"],
    queryFn: async () => (await api.get("/branches")).data as Branch[],
  });
  const create = useMutation({
    mutationFn: async (values: { name: string; code: string; address: string; phone: string; email: string | null }) =>
      (await api.post("/branches", { ...values, isActive: true, allowNegativeStock: false })).data,
    onSuccess: () => {
      setSuccess("Branch created successfully.");
      setFormError("");
      setCreating(false);
      setCreateValues({ name: "", code: "", address: "", phone: "", email: "" });
      void queryClient.invalidateQueries({ queryKey: ["branches"] });
    },
    onError: (error) => setFormError(getErrorMessage(error)),
  });
  const update = useMutation({
    mutationFn: ({ id, values }: { id: number; values: BranchForm }) => api.patch(`/branches/${id}`, {
      ...values,
      name: values.name.trim(),
      code: values.code.trim(),
      address: values.address.trim() || null,
      phone: values.phone.trim() || null,
      email: values.email.trim() || null,
      timezone: values.timezone.trim(),
    }),
    onSuccess: () => {
      setSuccess("Branch updated successfully.");
      setEditError("");
      setEditingBranch(null);
      setEditValues(null);
      setEditSnapshot("");
      void queryClient.invalidateQueries({ queryKey: ["branches"] });
    },
    onError: (error) => setEditError(getErrorMessage(error)),
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.delete(`/branches/${id}`),
    onSuccess: () => {
      setSuccess("Branch deleted successfully.");
      setFormError("");
      void queryClient.invalidateQueries({ queryKey: ["branches"] });
    },
    onError: (error) => setFormError(getErrorMessage(error)),
  });
  const branchRows = branches.data ?? [];
  const activeBranches = branchRows.filter((branch) => branch.isActive);
  const inactiveBranches = branchRows.filter((branch) => !branch.isActive);
  const isEditDirty = Boolean(editValues && JSON.stringify(editValues) !== editSnapshot);
  const closeEdit = () => {
    if (isEditDirty && !window.confirm("Discard your unsaved branch changes?")) return;
    setEditingBranch(null);
    setEditValues(null);
    setEditSnapshot("");
    setEditError("");
  };
  const closeCreate = () => {
    if (create.isPending) return;
    if (createDirty && !window.confirm("Discard your unsaved branch details?")) return;
    setCreating(false);
    setCreateValues({ name: "", code: "", address: "", phone: "", email: "" });
    setFormError("");
  };
  const beginEdit = (branch: Branch) => {
    const values: BranchForm = {
      name: branch.name,
      code: branch.code,
      address: branch.address ?? "",
      phone: branch.phone ?? "",
      email: branch.email ?? "",
      timezone: branch.timezone,
      isActive: branch.isActive,
      allowNegativeStock: branch.allowNegativeStock,
    };
    setEditingBranch(branch);
    setEditValues(values);
    setEditSnapshot(JSON.stringify(values));
    setEditError("");
    setFormError("");
  };
  const renderBranchTable = (rows: Branch[], active: boolean) => rows.length ? <EnterpriseTable
    columns={["Branch name", "Branch code", "Location", "Contact information", "Status", "Actions"]}
    rows={rows.map((branch) => [
      <strong key="name">{branch.name}</strong>,
      branch.code,
      branch.address || "—",
      <span key="contact">{[branch.phone, branch.email].filter(Boolean).join(" · ") || "—"}</span>,
      <span key="status" className={`enterprise-status ${branch.isActive ? "success" : "warning"}`}>{branch.isActive ? "Active" : "Inactive"}</span>,
      <div key="actions" className="row-actions">
        <button type="button" className="small-action" onClick={() => beginEdit(branch)}>Edit</button>
        {branch.code.toUpperCase() === "MAIN"
          ? <span className="branch-protected-label">Default branch</span>
          : <button type="button" className="small-action reject-action" disabled={remove.isPending}
              onClick={() => {
                if (window.confirm(`Delete ${branch.name}? Deletion is allowed only when the branch has no linked users, stock, transactions, or other dependent records.`)) {
                  setFormError("");
                  setSuccess("");
                  remove.mutate(branch.id);
                }
              }}><Trash2 size={13} /> Delete</button>}
      </div>,
    ])}
  /> : <EmptyState title={`No ${active ? "active" : "inactive"} branches`} detail={active ? "Create a branch to add another location." : "Inactive branches will appear here."} />;
  return <EnterprisePageShell title="Branch Management" eyebrow="ENTERPRISE NETWORK" actions={<button className="button button-dark" onClick={() => {
    setFormError("");
    setSuccess("");
    setCreating(true);
  }}><Plus size={15} /> Add branch</button>}>
    {formError && !creating && <div role="alert" className="error-banner">{formError}</div>}
    {success && <div role="status" className="success-banner">{success}</div>}
    <section className="panel enterprise-table-panel">
        <div className="panel-heading"><div><div className="eyebrow">LOCATIONS</div><h2>Active branches</h2></div><span className="count-badge">{activeBranches.length}</span></div>
        {branches.isPending ? <LoadingRows /> : branches.isError ? <ErrorBanner message={getErrorMessage(branches.error)} onRetry={() => void branches.refetch()} /> :
          renderBranchTable(activeBranches, true)}
    </section>
    <section className="panel enterprise-table-panel">
      <div className="panel-heading"><div><div className="eyebrow">ARCHIVED LOCATIONS</div><h2>Inactive branches</h2></div><span className="count-badge">{inactiveBranches.length}</span></div>
      {branches.isPending ? <LoadingRows /> : branches.isError ? <ErrorBanner message={getErrorMessage(branches.error)} onRetry={() => void branches.refetch()} /> :
        renderBranchTable(inactiveBranches, false)}
    </section>
    {editingBranch && editValues && <RecordEditModal
      title={`Edit ${editingBranch.name}`}
      onRequestClose={closeEdit}
      closeDisabled={update.isPending}
      actions={<>
        <button type="button" className="button button-light" onClick={closeEdit} disabled={update.isPending}>Cancel</button>
        <button type="submit" form="branch-edit-form" className="button button-dark" disabled={update.isPending}>{update.isPending ? "Saving…" : "Save changes"}</button>
      </>}
    >
      {editError && <div role="alert" className="error-banner">{editError}</div>}
      <form id="branch-edit-form" className="enterprise-form" noValidate onSubmit={(event) => {
        event.preventDefault();
        const values = editValues;
        const name = values.name.trim();
        const code = values.code.trim();
        const email = values.email.trim();
        if (name.length < 2 || name.length > 120) {
          setEditError("Branch name must be between 2 and 120 characters.");
          return;
        }
        if (!/^[A-Za-z0-9_-]{2,30}$/.test(code)) {
          setEditError("Branch code must be 2-30 letters, numbers, underscores, or hyphens.");
          return;
        }
        if (values.address.length > 500 || values.phone.length > 40 || values.timezone.trim().length > 64
          || !values.timezone.trim()) {
          setEditError("Check the address, phone, and timezone lengths.");
          return;
        }
        if (email.length > 254 || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
          setEditError("Enter a valid branch email address.");
          return;
        }
        setEditError("");
        setSuccess("");
        update.mutate({ id: editingBranch.id, values });
      }}>
        <label>Branch name<input required maxLength={120} value={editValues.name} onChange={(event) => setEditValues({ ...editValues, name: event.target.value })} /></label>
        <label>Branch code<input required maxLength={30} value={editValues.code} onChange={(event) => setEditValues({ ...editValues, code: event.target.value })} /></label>
        <label>Location<input maxLength={500} value={editValues.address} onChange={(event) => setEditValues({ ...editValues, address: event.target.value })} /></label>
        <label>Phone<input maxLength={40} value={editValues.phone} onChange={(event) => setEditValues({ ...editValues, phone: event.target.value })} /></label>
        <label>Email<input type="email" maxLength={254} value={editValues.email} onChange={(event) => setEditValues({ ...editValues, email: event.target.value })} /></label>
        <label>Timezone<input required maxLength={64} value={editValues.timezone} onChange={(event) => setEditValues({ ...editValues, timezone: event.target.value })} /></label>
        <label className="branch-checkbox"><input type="checkbox" checked={editValues.isActive} onChange={(event) => setEditValues({ ...editValues, isActive: event.target.checked })} /> Active branch</label>
        <label className="branch-checkbox"><input type="checkbox" checked={editValues.allowNegativeStock} onChange={(event) => setEditValues({ ...editValues, allowNegativeStock: event.target.checked })} /> Allow negative stock</label>
      </form>
    </RecordEditModal>}
    {creating && <RecordEditModal title="Create branch" closeDisabled={create.isPending} onRequestClose={closeCreate}
      actions={<>
        <button type="button" className="button button-light" onClick={closeCreate} disabled={create.isPending}>Cancel</button>
        <button type="submit" form="branch-create-form" className="button button-dark" disabled={create.isPending}>
          {create.isPending ? "Saving…" : "Create branch"}
        </button>
      </>}>
      {formError && <div role="alert" className="error-banner">{formError}</div>}
      <form id="branch-create-form" className="enterprise-form" onSubmit={(event) => {
        event.preventDefault();
        setFormError("");
        setSuccess("");
        create.mutate({
          name: createValues.name,
          code: createValues.code,
          address: createValues.address,
          phone: createValues.phone,
          email: createValues.email.trim() || null,
        });
      }}>
        <label>Branch name<input name="name" required value={createValues.name} placeholder="e.g. Westlands Branch"
          onChange={(event) => setCreateValues({ ...createValues, name: event.target.value })} /></label>
        <label>Branch code<input name="code" required value={createValues.code} placeholder="WEST"
          onChange={(event) => setCreateValues({ ...createValues, code: event.target.value })} /></label>
        <label>Address<input name="address" value={createValues.address} placeholder="Physical address"
          onChange={(event) => setCreateValues({ ...createValues, address: event.target.value })} /></label>
        <label>Phone<input name="phone" value={createValues.phone} placeholder="+254..."
          onChange={(event) => setCreateValues({ ...createValues, phone: event.target.value })} /></label>
        <label>Email<input name="email" type="email" value={createValues.email} placeholder="branch@example.com"
          onChange={(event) => setCreateValues({ ...createValues, email: event.target.value })} /></label>
      </form>
    </RecordEditModal>}
  </EnterprisePageShell>;
}

export function OfflineSyncPage() {
  const sync = useQuery({
    queryKey: ["offline-sync"],
    queryFn: async () => (await api.get("/sync-monitor/offline-sales")).data as Array<{ offlineId: string; branch: string; cashier: string; status: string; receiptNumber: string | null; attempts: number; error: string | null; createdAt: string }>,
  });
  const rows = sync.data ?? [];
  return <EnterprisePageShell title="Offline Synchronization" eyebrow="POS NETWORK MONITOR" actions={<button className="button button-light" onClick={() => void sync.refetch()}><RefreshCw size={15} /> Refresh</button>}>
    <section className="panel enterprise-table-panel">
      <div className="panel-heading"><div><div className="eyebrow">SYNC QUEUE</div><h2>Transaction monitor</h2></div><span className="count-badge">{rows.length}</span></div>
      {sync.isPending ? <LoadingRows /> : sync.isError ? <ErrorBanner message={getErrorMessage(sync.error)} onRetry={() => void sync.refetch()} /> :
        rows.length ? <EnterpriseTable
          columns={["Offline ID", "Branch", "Cashier", "Status", "Receipt", "Attempts", "Created"]}
          rows={rows.map((row) => [row.offlineId, row.branch, row.cashier,
            <span key="status" className={`enterprise-status ${row.status === "synced" ? "success" : row.status === "failed" ? "danger" : "warning"}`}>{row.status.toUpperCase()}</span>,
            row.receiptNumber || "—", row.attempts, new Date(row.createdAt).toLocaleString("en-KE")])}
        /> : <EmptyState title="No offline transactions" detail="Pending offline sales will appear here." />}
    </section>
  </EnterprisePageShell>;
}

export function RecycleBinPage() {
  const query = useQueryClient();
  const [notice, setNotice] = useState("");
  const recycleBin = useQuery({
    queryKey: ["recycle-bin"],
    queryFn: async () => (await api.get<{ products: Array<{
      id: number; sku: string; name: string; category: string | null; deletedBy: string | null;
      deletedAt: string; expiresAt: string;
    }> }>("/settings/recycle-bin")).data.products,
  });
  const restore = useMutation({
    mutationFn: ({ id }: { id: number; name: string }) => api.post(`/settings/recycle-bin/products/${id}/restore`),
    onSuccess: (_response, product) => {
      setNotice(`${product.name} restored to the product catalogue.`);
      void query.invalidateQueries({ queryKey: ["recycle-bin"] });
      void query.invalidateQueries({ queryKey: ["products"] });
      void query.invalidateQueries({ queryKey: ["product-categories"] });
      void query.invalidateQueries({ queryKey: ["inventory-summary"] });
      void query.invalidateQueries({ queryKey: ["inventory"] });
      void query.invalidateQueries({ queryKey: ["inventory-expiry"] });
      void query.invalidateQueries({ queryKey: ["dashboard"] });
      void query.invalidateQueries({ queryKey: ["reports"] });
    },
  });
  const products = recycleBin.data ?? [];
  return <EnterprisePageShell
    title="Recycle Bin"
    eyebrow="RECENTLY DELETED"
    actions={<button className="button button-light" type="button" onClick={() => void recycleBin.refetch()}><RefreshCw size={15} /> Refresh</button>}
  >
    <section className="panel enterprise-summary-panel">
      <div className="panel-heading"><div><div className="eyebrow">30-DAY RETENTION</div><h2>Restore before expiry</h2></div></div>
      <p>Deleted products and their linked history remain here for 30 days. Restore them before expiry; after that, affected sales and stock history are permanently removed. Audit logs are retained.</p>
    </section>
    {notice && <div role="status" className="success-banner">{notice}</div>}
    {restore.isError && <ErrorBanner message={getErrorMessage(restore.error)} onRetry={() => restore.reset()} />}
    <section className="panel enterprise-table-panel">
      <div className="panel-heading"><div><div className="eyebrow">DELETED PRODUCTS</div><h2>Recoverable items</h2></div><span className="count-badge">{products.length}</span></div>
      {recycleBin.isPending ? <LoadingRows /> : recycleBin.isError
        ? <ErrorBanner message={getErrorMessage(recycleBin.error)} onRetry={() => void recycleBin.refetch()} />
        : products.length ? <EnterpriseTable
          columns={["Product", "SKU", "Category", "Deleted by", "Deleted", "Permanent deletion", "Action"]}
          rows={products.map((product) => [
            <strong key="name">{product.name}</strong>,
            product.sku,
            product.category || "—",
            product.deletedBy || "System",
            new Date(product.deletedAt).toLocaleString("en-KE"),
            new Date(product.expiresAt).toLocaleString("en-KE"),
            <button
              key="restore"
              className="small-action"
              type="button"
              disabled={restore.isPending}
              onClick={() => {
                setNotice("");
                restore.mutate({ id: product.id, name: product.name });
              }}
            >Restore</button>,
          ])}
        /> : <EmptyState title="Recycle Bin is empty" detail="Deleted products will remain recoverable here for 30 days." />}
    </section>
  </EnterprisePageShell>;
}

export function BackupsPage() {
  const backups = useQuery({
    queryKey: ["backups"],
    queryFn: async () => (await api.get("/backups")).data as Array<{ id: number; filename: string; status: string; sizeBytes: number | null; checksum: string; createdAt: string }>,
  });
  const create = useMutation({
    mutationFn: async () => (await api.post("/backups/create")).data,
    onSuccess: () => void backups.refetch(),
  });
  const backupRows = backups.data ?? [];
  return <EnterprisePageShell title="Database Backups" eyebrow="DATA PROTECTION" actions={<button className="button button-dark" onClick={() => create.mutate()} disabled={create.isPending}><ShieldCheck size={15} /> {create.isPending ? "Creating…" : "Create backup"}</button>}>
    {create.isError && <div role="alert" className="error-banner">{getErrorMessage(create.error)}</div>}
    <section className="panel enterprise-summary-panel">
      <div className="panel-heading"><div><div className="eyebrow">POLICY</div><h2>Backup configuration</h2></div></div>
      <p>Encrypted backups are written to <strong>BACKUP_STORAGE_DIR</strong> outside the live database. Scheduled jobs and restoration require administrator control.</p>
    </section>
    <section className="panel enterprise-table-panel">
      <div className="panel-heading"><div><div className="eyebrow">HISTORY</div><h2>Available backups</h2></div><span className="count-badge">{backupRows.length}</span></div>
      {backups.isPending ? <LoadingRows /> : backups.isError ? <ErrorBanner message={getErrorMessage(backups.error)} onRetry={() => void backups.refetch()} /> : backupRows.length ? <EnterpriseTable
        columns={["File", "Status", "Size", "Checksum", "Created"]}
        rows={backupRows.map((row) => [row.filename, <span key="status" className={`enterprise-status ${row.status === "verified" ? "success" : "danger"}`}>{row.status}</span>, row.sizeBytes ? `${Math.ceil(row.sizeBytes / 1024)} KB` : "—", row.checksum.slice(0, 16), new Date(row.createdAt).toLocaleString("en-KE")])}
      /> : <EmptyState title="No backups" detail="Create the first verified database backup." />}
    </section>
  </EnterprisePageShell>;
}

export function PriceHistoryPage() {
  const [search, setSearch] = useState("");
  const history = useQuery({
    queryKey: ["price-history", search],
    queryFn: async () => (await api.get("/price-history", { params: { q: search || undefined } })).data as Array<{ productName: string; sku: string; branch: string | null; changedBy: string | null; previousBuyingPrice: string | null; newBuyingPrice: string | null; previousSellingPrice: string | null; newSellingPrice: string | null; reason: string | null; createdAt: string }>,
  });
  const rows = history.data ?? [];
  return <EnterprisePageShell title="Product Price History" eyebrow="AUDIT AND CONTROL">
    <section className="panel enterprise-table-panel">
      <div className="enterprise-toolbar"><div className="table-search"><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search product or SKU" /></div></div>
      {history.isPending ? <LoadingRows /> : history.isError ? <ErrorBanner message={getErrorMessage(history.error)} onRetry={() => void history.refetch()} /> :
        rows.length ? <EnterpriseTable
          columns={["Product", "Branch", "Buying price", "Selling price", "Changed by", "Reason", "Date"]}
          rows={rows.map((row) => [`${row.productName} (${row.sku})`, row.branch || "All branches",
            `${row.previousBuyingPrice ?? "—"} → ${row.newBuyingPrice ?? "—"}`,
            `${row.previousSellingPrice ?? "—"} → ${row.newSellingPrice ?? "—"}`,
            row.changedBy || "System", row.reason || "—", new Date(row.createdAt).toLocaleString("en-KE")])}
        /> : <EmptyState title="No price changes" detail="Authorized buying or selling price changes will appear here." />}
    </section>
  </EnterprisePageShell>;
}

export function NotificationsPage({ user }: { user: User }) {
  const query = useQueryClient();
  const isAdmin = user.roles.includes("admin");
  const [messageOpen, setMessageOpen] = useState(false);
  const [messageValues, setMessageValues] = useState({ recipient: "", message: "" });
  const [successNotice, setSuccessNotice] = useState("");
  const notifications = useQuery({
    queryKey: ["notifications"],
    queryFn: async () => (await api.get("/notifications")).data as Array<{ recipient: string; status: string; providerMessageId: string | null; attempts: number; error: string | null; createdAt: string }>,
  });
  const settings = useQuery({
    queryKey: ["notification-settings"],
    queryFn: async () => (await api.get("/notifications/settings")).data,
    enabled: isAdmin,
  });
  const saveSettings = useMutation({
    mutationFn: (values: { enabled: boolean; dailySummaryEnabled: boolean; lowStockEnabled: boolean; receiptEnabled: boolean }) =>
      api.put("/notifications/settings", values),
    onSuccess: () => void query.invalidateQueries({ queryKey: ["notification-settings"] }),
  });
  const send = useMutation({
    mutationFn: async (values: { recipient: string; message: string }) => (await api.post("/notifications/send", values)).data,
    onSuccess: () => {
      setMessageOpen(false);
      setMessageValues({ recipient: "", message: "" });
      setSuccessNotice("WhatsApp notification submitted.");
      void query.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
  const closeMessage = () => {
    if (send.isPending) return;
    if ((messageValues.recipient || messageValues.message) && !window.confirm("Discard your unsent message?")) return;
    setMessageOpen(false);
    setMessageValues({ recipient: "", message: "" });
  };
  const rows = notifications.data ?? [];
  const settingsData = settings.data as {
    enabled: boolean; dailySummaryEnabled: boolean; lowStockEnabled: boolean; receiptEnabled: boolean;
  } | null | undefined;
  return <EnterprisePageShell title="Notification Centre" eyebrow="WHATSAPP AND DELIVERY" actions={isAdmin ? <button className="button button-dark" onClick={() => {
    setSuccessNotice("");
    send.reset();
    setMessageOpen(true);
  }}><Smartphone size={15} /> New message</button> : undefined}>
    {successNotice && <div role="status" className="success-banner">{successNotice}</div>}
    {send.isError && !messageOpen && <div role="alert" className="error-banner">{getErrorMessage(send.error)}</div>}
    {saveSettings.isError && <ErrorBanner message={getErrorMessage(saveSettings.error)} onRetry={() => {
      if (settingsData) saveSettings.mutate(settingsData);
    }} />}
    <div className="enterprise-grid notification-center-grid">
      {isAdmin && <section className="panel enterprise-form-panel">
        <div className="panel-heading"><div><div className="eyebrow">AUTOMATIC RECEIPTS</div><h2>Sale notifications</h2></div></div>
        {settings.isPending ? <LoadingRows /> : settings.isError ? <ErrorBanner message={getErrorMessage(settings.error)} onRetry={() => void settings.refetch()} /> : settingsData && <>
          <label className="notification-setting"><input type="checkbox" checked={settingsData.enabled} disabled={saveSettings.isPending} onChange={(event) => saveSettings.mutate({ ...settingsData, enabled: event.target.checked })} /><span><strong>Enable WhatsApp notifications</strong><small>Master switch for automatic messages.</small></span></label>
          <label className="notification-setting"><input type="checkbox" checked={settingsData.receiptEnabled} disabled={saveSettings.isPending || !settingsData.enabled} onChange={(event) => saveSettings.mutate({ ...settingsData, receiptEnabled: event.target.checked })} /><span><strong>Send receipt after each successful sale</strong><small>Requires a customer with a phone number on the sale.</small></span></label>
          <p className="operation-note">Configure the server-side WhatsApp credentials and an approved receipt template in the server environment. Provider acceptance is recorded as “sent”; it is not a delivery confirmation.</p>
        </>}
      </section>}
      <section className="panel enterprise-table-panel">
        <div className="panel-heading"><div><div className="eyebrow">DELIVERY HISTORY</div><h2>Messages</h2></div><span className="count-badge">{rows.length}</span></div>
        {notifications.isPending ? <LoadingRows /> : notifications.isError ? <ErrorBanner message={getErrorMessage(notifications.error)} onRetry={() => void notifications.refetch()} /> : rows.length ? <EnterpriseTable
          columns={["Recipient", "Status", "Provider ID", "Attempts", "Sent"]}
          rows={rows.map((row) => [row.recipient, <span key="status" className={`enterprise-status ${row.status === "delivered" || row.status === "sent" ? "success" : row.status === "failed" ? "danger" : "warning"}`}>{row.status}</span>, row.providerMessageId || "—", row.attempts, new Date(row.createdAt).toLocaleString("en-KE")])}
        /> : <EmptyState title="No notifications" detail="Delivery attempts will appear here." />}
      </section>
    </div>
    {messageOpen && <RecordEditModal title="Send WhatsApp notification" closeDisabled={send.isPending} onRequestClose={closeMessage}
      actions={<>
        <button type="button" className="button button-light" onClick={closeMessage} disabled={send.isPending}>Cancel</button>
        <button type="submit" form="notification-send-form" className="button button-dark" disabled={send.isPending || settings.isError}>
          {send.isPending ? "Sending…" : "Send WhatsApp"}
        </button>
      </>}>
      {send.isError && <ErrorBanner message={getErrorMessage(send.error)} onRetry={() => send.reset()} />}
      <form id="notification-send-form" className="enterprise-form" onSubmit={(event) => {
        event.preventDefault();
        send.mutate({ recipient: messageValues.recipient, message: messageValues.message });
      }}>
        <label>Recipient phone<input name="recipient" required value={messageValues.recipient} placeholder="2547XXXXXXXX"
          onChange={(event) => setMessageValues({ ...messageValues, recipient: event.target.value })} /></label>
        <label>Message<textarea name="message" required rows={5} value={messageValues.message} placeholder="Enter notification text"
          onChange={(event) => setMessageValues({ ...messageValues, message: event.target.value })} /></label>
      </form>
    </RecordEditModal>}
  </EnterprisePageShell>;
}

export function ElectronicReceiptsPage({ user }: { user: User }) {
  const [search, setSearch] = useState("");
  const [selectedReceiptId, setSelectedReceiptId] = useState<number | null>(null);
  const [selectedSaleId, setSelectedSaleId] = useState<number | null>(null);
  const [receiptWidth, setReceiptWidth] = useState<"58mm" | "80mm">("80mm");
  const canReprint = user.modules?.includes("transaction_reprint") === true;
  const receipts = useQuery({
    queryKey: ["electronic-receipts", search],
    queryFn: async () => (await api.get("/electronic-receipts", { params: { q: search || undefined } })).data as Array<{ id: number; saleId: number; receiptNumber: string; total: string; cashier: string; branch: string; createdAt: string }>,
  });
  const receipt = useQuery({
    queryKey: ["electronic-receipt-reprint", selectedReceiptId],
    enabled: selectedReceiptId !== null,
    queryFn: async () => (await api.get<SaleReceipt>(`/sales/${selectedReceiptId}/receipt`)).data,
  });
  const saleDetail = useQuery({
    queryKey: ["electronic-receipt-sale-detail", selectedSaleId],
    enabled: selectedSaleId !== null,
    queryFn: async () => (await api.get<SaleReceipt>(`/sales/${selectedSaleId}`)).data,
  });
  const rows = receipts.data ?? [];
  return <EnterprisePageShell title="Electronic Receipts" eyebrow="DIGITAL DOCUMENTS">
    <section className="panel enterprise-table-panel">
      <div className="enterprise-toolbar"><div className="table-search"><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search receipt or cashier" /></div></div>
      {selectedReceiptId !== null && receipt.isPending && <div role="status" className="success-banner">Loading receipt for reprint…</div>}
      {selectedReceiptId !== null && receipt.isError && <ErrorBanner message={getErrorMessage(receipt.error)} onRetry={() => void receipt.refetch()} />}
      {receipts.isPending ? <LoadingRows /> : receipts.isError ? <ErrorBanner message={getErrorMessage(receipts.error)} onRetry={() => void receipts.refetch()} /> :
        rows.length ? <EnterpriseTable
          columns={["Receipt", "Branch", "Cashier", "Total", "Date", "Action"]}
          rows={rows.map((row) => [row.receiptNumber, row.branch, row.cashier, money(row.total),
            new Date(row.createdAt).toLocaleString("en-KE"),
            <div key="actions" className="row-actions">
              {user.modules?.includes("sales") && <button className="small-action" onClick={() => setSelectedSaleId(row.saleId)}>View sale</button>}
              {canReprint && <button className="small-action" onClick={() => setSelectedReceiptId(row.saleId)}>Reprint</button>}
            </div>])}
        /> : <EmptyState title="No electronic receipts" detail="Completed sales generate digital receipts automatically." />}
    </section>
    {receipt.data && <ReceiptDialog
      receipt={receipt.data}
      width={receiptWidth}
      onWidthChange={setReceiptWidth}
      onClose={() => setSelectedReceiptId(null)}
      allowPrinting={canReprint}
    />}
    {selectedSaleId !== null && <RecordEditModal title={saleDetail.data?.sale.receiptNumber ?? "Sale details"}
      onRequestClose={() => setSelectedSaleId(null)}
      actions={<button type="button" className="button button-light" onClick={() => setSelectedSaleId(null)}>Close</button>}>
      {saleDetail.isError && <ErrorBanner message={getErrorMessage(saleDetail.error)} onRetry={() => void saleDetail.refetch()} />}
      {saleDetail.isPending ? <LoadingRows /> : saleDetail.data && <>
        <div className="transaction-detail-summary">
          <div><span>Transaction</span><strong>#{saleDetail.data.sale.id}</strong></div>
          <div><span>Date</span><strong>{new Date(saleDetail.data.sale.createdAt).toLocaleString("en-KE")}</strong></div>
          <div><span>Cashier</span><strong>{saleDetail.data.sale.cashier}</strong></div>
          <div><span>Customer</span><strong>{saleDetail.data.sale.customer ?? "Walk-in"}</strong></div>
          <div><span>Subtotal</span><strong>{money(saleDetail.data.sale.subtotal)}</strong></div>
          <div><span>Discount</span><strong>{money(saleDetail.data.sale.discount)}</strong></div>
          <div><span>Tax</span><strong>{money(saleDetail.data.sale.tax)}</strong></div>
          <div><span>Total</span><strong>{money(saleDetail.data.sale.total)}</strong></div>
          <div><span>Status</span><strong>{saleDetail.data.sale.status}</strong></div>
        </div>
        <div className="product-table-wrap"><table className="product-table"><thead><tr><th>PRODUCT</th><th>SKU</th><th>QUANTITY</th><th>UNIT PRICE</th><th>LINE TOTAL</th></tr></thead><tbody>
          {saleDetail.data.items.map((item) => <tr key={item.id}><td>{item.name}</td><td>{item.sku}</td><td>{Number(item.quantity).toLocaleString("en-KE")}</td><td>{money(item.unitPrice)}</td><td className="price-cell">{money(item.lineTotal)}</td></tr>)}
        </tbody></table></div>
        <div className="transaction-payment-list"><strong>Payment methods</strong>{saleDetail.data.payments.map((payment, index) =>
          <span key={`${payment.method}-${index}`}>{payment.method.replaceAll("_", " ")} · {money(payment.amount)} · {payment.status}</span>)}</div>
      </>}
    </RecordEditModal>}
  </EnterprisePageShell>;
}
