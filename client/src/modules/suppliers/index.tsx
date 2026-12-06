import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import { api, getErrorMessage, type User } from "../../api";
import { RecordModal as RecordEditModal } from "../../RecordModal";
import { EmptyState, ErrorBanner, PageHeader } from "../../shared";

type SupplierRecord = {
  id: number; name: string; contactName: string | null; email: string | null;
  phone: string | null; address: string | null; taxPin: string | null;
};

type SupplierForm = {
  name: string; contactName: string; email: string; phone: string; address: string; taxPin: string;
};

export function SuppliersPage({ user }: { user: User }) {
  const query = useQueryClient();
  const canManage = user.roles.some((role) => ["admin", "manager", "procurement_officer"].includes(role));
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [form, setForm] = useState<SupplierForm>({ name: "", contactName: "", email: "", phone: "", taxPin: "", address: "" });
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<SupplierRecord | null>(null);
  const [editForm, setEditForm] = useState<SupplierForm | null>(null);
  const [editSnapshot, setEditSnapshot] = useState("");
  const [editError, setEditError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<SupplierRecord | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const suppliers = useQuery({
    queryKey: ["suppliers"],
    queryFn: async () => (await api.get<{ suppliers: SupplierRecord[] }>("/suppliers")).data.suppliers,
  });
  const create = useMutation({
    mutationFn: () => api.post("/suppliers", form),
    onSuccess: () => {
      setForm({ name: "", contactName: "", email: "", phone: "", taxPin: "", address: "" });
      setError("");
      setFormOpen(false);
      setSuccess("Supplier added.");
      void query.invalidateQueries({ queryKey: ["suppliers"] });
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const update = useMutation({
    mutationFn: ({ id, values }: { id: number; values: SupplierForm }) => api.patch(`/suppliers/${id}`, values),
    onSuccess: () => {
      setEditing(null);
      setEditForm(null);
      setEditSnapshot("");
      setEditError("");
      setSuccess("Supplier details updated.");
      void query.invalidateQueries({ queryKey: ["suppliers"] });
    },
    onError: (reason) => setEditError(getErrorMessage(reason)),
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.delete(`/suppliers/${id}`),
    onSuccess: () => {
      setDeleteTarget(null);
      setDeleteError("");
      setSuccess("Supplier deleted.");
      void query.invalidateQueries({ queryKey: ["suppliers"] });
    },
    onError: (reason) => setDeleteError(getErrorMessage(reason)),
  });
  const closeForm = () => {
    if (create.isPending) return;
    if (Object.values(form).some(Boolean) && !window.confirm("Discard the supplier details you entered?")) return;
    setFormOpen(false);
    setForm({ name: "", contactName: "", email: "", phone: "", taxPin: "", address: "" });
    setError("");
  };
  const beginEdit = (supplier: SupplierRecord) => {
    const values: SupplierForm = {
      name: supplier.name,
      contactName: supplier.contactName ?? "",
      email: supplier.email ?? "",
      phone: supplier.phone ?? "",
      address: supplier.address ?? "",
      taxPin: supplier.taxPin ?? "",
    };
    setEditing(supplier);
    setEditForm(values);
    setEditSnapshot(JSON.stringify(values));
    setEditError("");
    setSuccess("");
  };
  const closeEdit = () => {
    if (update.isPending) return;
    if (editForm && JSON.stringify(editForm) !== editSnapshot
      && !window.confirm("Discard your unsaved supplier changes?")) return;
    setEditing(null);
    setEditForm(null);
    setEditSnapshot("");
    setEditError("");
  };
  const openDelete = (supplier: SupplierRecord) => {
    setDeleteTarget(supplier);
    setDeleteError("");
    setSuccess("");
  };
  return <section className="page-content operations-page"><PageHeader eyebrow="SUPPLIER DIRECTORY" title="Suppliers" detail="Keep supplier contacts ready for your next purchase order."
    actions={canManage && <button className="button button-dark" onClick={() => { setError(""); setSuccess(""); setFormOpen(true); }}><Plus size={15} /> Add supplier</button>} />
    {success && <div role="status" className="success-banner">{success}<button type="button" onClick={() => setSuccess("")} aria-label="Dismiss"><X size={15} /></button></div>}
    {error && !formOpen && <ErrorBanner message={error} onRetry={() => setError("")} />}
    {canManage && formOpen && <RecordEditModal title="Register a supplier" closeDisabled={create.isPending} onRequestClose={closeForm} actions={<>
      <button type="button" className="button button-light" onClick={closeForm} disabled={create.isPending}>Cancel</button>
      <button type="submit" form="supplier-create-form" className="button button-dark" disabled={create.isPending}>{create.isPending ? "Saving…" : "Save supplier"}</button>
    </>}>
      {error && <ErrorBanner message={error} onRetry={() => setError("")} />}
      <form id="supplier-create-form" className="operation-form supplier-form" onSubmit={(event) => { event.preventDefault(); setError(""); create.mutate(); }}>
        <label>Business name<input required minLength={2} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
        <label>Contact person<input value={form.contactName} onChange={(event) => setForm({ ...form, contactName: event.target.value })} /></label>
        <label>Email<input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></label>
        <label>Phone<input value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} /></label>
        <label>KRA PIN<input value={form.taxPin} onChange={(event) => setForm({ ...form, taxPin: event.target.value })} /></label>
        <label>Address<input value={form.address} onChange={(event) => setForm({ ...form, address: event.target.value })} /></label>
      </form>
    </RecordEditModal>}
    {editing && editForm && <RecordEditModal title={`Edit ${editing.name}`} closeDisabled={update.isPending} onRequestClose={closeEdit} actions={<>
      <button type="button" className="button button-light" onClick={closeEdit} disabled={update.isPending}>Cancel</button>
      <button type="submit" form="supplier-edit-form" className="button button-dark" disabled={update.isPending}>{update.isPending ? "Saving…" : "Save Changes"}</button>
    </>}>
      {editError && <ErrorBanner message={editError} onRetry={() => setEditError("")} />}
      <form id="supplier-edit-form" className="operation-form supplier-form" onSubmit={(event) => {
        event.preventDefault();
        update.mutate({ id: editing.id, values: editForm });
      }}>
        <label>Business name<input required minLength={2} maxLength={180} value={editForm.name} onChange={(event) => setEditForm({ ...editForm, name: event.target.value })} /></label>
        <label>Contact person<input maxLength={150} value={editForm.contactName} onChange={(event) => setEditForm({ ...editForm, contactName: event.target.value })} /></label>
        <label>Email<input type="email" maxLength={254} value={editForm.email} onChange={(event) => setEditForm({ ...editForm, email: event.target.value })} /></label>
        <label>Phone<input maxLength={40} value={editForm.phone} onChange={(event) => setEditForm({ ...editForm, phone: event.target.value })} /></label>
        <label>KRA PIN<input maxLength={30} value={editForm.taxPin} onChange={(event) => setEditForm({ ...editForm, taxPin: event.target.value })} /></label>
        <label>Address<input maxLength={500} value={editForm.address} onChange={(event) => setEditForm({ ...editForm, address: event.target.value })} /></label>
      </form>
    </RecordEditModal>}
    {deleteTarget && <RecordEditModal title="Delete supplier?" closeDisabled={remove.isPending}
      onRequestClose={() => { if (!remove.isPending) { setDeleteTarget(null); setDeleteError(""); } }}
      actions={<>
        <button type="button" className="button button-light" onClick={() => { setDeleteTarget(null); setDeleteError(""); }} disabled={remove.isPending}>Cancel</button>
        <button type="button" className="button button-dark" onClick={() => remove.mutate(deleteTarget.id)} disabled={remove.isPending}>
          {remove.isPending ? "Deleting…" : "Delete supplier"}
        </button>
      </>}>
      {deleteError && <ErrorBanner message={deleteError} onRetry={() => setDeleteError("")} />}
      <p className="operation-note">Delete {deleteTarget.name}? Suppliers linked to purchase orders or purchase requests cannot be deleted. Existing purchase history will never be removed.</p>
    </RecordEditModal>}
    <section className="panel operation-table-panel"><div className="panel-heading"><div><div className="eyebrow">ACTIVE CONTACTS</div><h2>Supplier list</h2></div></div>{suppliers.isError && <ErrorBanner message={getErrorMessage(suppliers.error)} onRetry={() => void suppliers.refetch()} />}
      <div className="product-table-wrap"><table className="product-table"><thead><tr><th>SUPPLIER</th><th>CONTACT</th><th>EMAIL</th><th>PHONE</th><th>KRA PIN</th>{canManage && <th>ACTIONS</th>}</tr></thead><tbody>{suppliers.data?.map((item) => <tr key={item.id}><td className="stock-cell">{item.name}</td><td>{item.contactName ?? "—"}</td><td>{item.email ?? "—"}</td><td>{item.phone ?? "—"}</td><td>{item.taxPin ?? "—"}</td>{canManage && <td className="row-actions">
        <button className="small-action" type="button" onClick={() => beginEdit(item)}>Edit</button>
        <button className="small-action small-action-danger" type="button" onClick={() => openDelete(item)}>Delete</button>
      </td>}</tr>)}</tbody></table>{!suppliers.isPending && !suppliers.data?.length && <EmptyState title="No suppliers registered" detail="Add supplier details to prepare purchase orders." />}</div>
    </section>
  </section>;
}
