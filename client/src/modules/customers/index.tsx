import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Search, X } from "lucide-react";
import { useState } from "react";
import { api, getErrorMessage, type User } from "../../api";
import { RecordModal as RecordEditModal } from "../../RecordModal";
import { EmptyState, ErrorBanner, PageHeader, money } from "../../shared";

type CustomerRecord = {
  id: number; name: string; phone: string | null; email: string | null; address: string | null;
  salesCount: number; lifetimeValue: string;
};

type CustomerForm = { name: string; phone: string; email: string; address: string };

export function CustomersPage({ user }: { user: User }) {
  const query = useQueryClient();
  const canCreate = user.roles.some((role) => ["admin", "manager", "cashier", "accountant"].includes(role));
  const canDelete = user.roles.some((role) => ["admin", "manager"].includes(role));
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<CustomerForm>({ name: "", phone: "", email: "", address: "" });
  const [editing, setEditing] = useState<CustomerRecord | null>(null);
  const [editForm, setEditForm] = useState<CustomerForm | null>(null);
  const [editSnapshot, setEditSnapshot] = useState("");
  const [editError, setEditError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<CustomerRecord | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const customers = useQuery({ queryKey: ["customers", search], queryFn: async () => (await api.get<{ customers: CustomerRecord[] }>("/customers", { params: { search } })).data.customers });
  const create = useMutation({
    mutationFn: () => api.post("/customers", form),
    onSuccess: () => {
      setForm({ name: "", phone: "", email: "", address: "" });
      setError("");
      setFormOpen(false);
      setSuccess("Customer added.");
      void query.invalidateQueries({ queryKey: ["customers"] });
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const update = useMutation({
    mutationFn: ({ id, values }: { id: number; values: CustomerForm }) => api.patch(`/customers/${id}`, values),
    onSuccess: () => {
      setEditing(null);
      setEditForm(null);
      setEditSnapshot("");
      setEditError("");
      setSuccess("Customer details updated.");
      void query.invalidateQueries({ queryKey: ["customers"] });
    },
    onError: (reason) => setEditError(getErrorMessage(reason)),
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.delete(`/customers/${id}`),
    onSuccess: () => {
      setDeleteTarget(null);
      setDeleteError("");
      setSuccess("Customer deleted.");
      void query.invalidateQueries({ queryKey: ["customers"] });
    },
    onError: (reason) => setDeleteError(getErrorMessage(reason)),
  });
  const closeForm = () => {
    if (create.isPending) return;
    if (Object.values(form).some(Boolean) && !window.confirm("Discard the customer details you entered?")) return;
    setFormOpen(false);
    setForm({ name: "", phone: "", email: "", address: "" });
    setError("");
  };
  const beginEdit = (customer: CustomerRecord) => {
    const values: CustomerForm = {
      name: customer.name,
      phone: customer.phone ?? "",
      email: customer.email ?? "",
      address: customer.address ?? "",
    };
    setEditing(customer);
    setEditForm(values);
    setEditSnapshot(JSON.stringify(values));
    setEditError("");
    setSuccess("");
  };
  const closeEdit = () => {
    if (update.isPending) return;
    if (editForm && JSON.stringify(editForm) !== editSnapshot
      && !window.confirm("Discard your unsaved customer changes?")) return;
    setEditing(null);
    setEditForm(null);
    setEditSnapshot("");
    setEditError("");
  };
  const openDelete = (customer: CustomerRecord) => {
    setDeleteTarget(customer);
    setDeleteError("");
    setSuccess("");
  };
  return <section className="page-content operations-page"><PageHeader eyebrow="CUSTOMER RELATIONSHIPS" title="Customers" detail="Maintain customer contacts and view their completed purchase history."
    actions={canCreate && <button className="button button-dark" onClick={() => { setError(""); setSuccess(""); setFormOpen(true); }}><Plus size={15} /> Add customer</button>} />
    {success && <div role="status" className="success-banner">{success}<button type="button" onClick={() => setSuccess("")} aria-label="Dismiss"><X size={15} /></button></div>}
    {error && !formOpen && <ErrorBanner message={error} onRetry={() => setError("")} />}
    {customers.isError && <ErrorBanner message={getErrorMessage(customers.error)} onRetry={() => void customers.refetch()} />}
    {canCreate && formOpen && <RecordEditModal title="Add a customer" closeDisabled={create.isPending} onRequestClose={closeForm} actions={<>
      <button type="button" className="button button-light" onClick={closeForm} disabled={create.isPending}>Cancel</button>
      <button type="submit" form="customer-create-form" className="button button-dark" disabled={create.isPending}>{create.isPending ? "Saving…" : "Save customer"}</button>
    </>}>
      {error && <ErrorBanner message={error} onRetry={() => setError("")} />}
      <form id="customer-create-form" className="operation-form" onSubmit={(event) => { event.preventDefault(); setError(""); create.mutate(); }}>
        <label>Customer name<input required minLength={2} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
        <label>Phone<input value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} /></label>
        <label>Email<input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></label>
        <label>Address<input value={form.address} onChange={(event) => setForm({ ...form, address: event.target.value })} /></label>
      </form>
    </RecordEditModal>}
    {editing && editForm && <RecordEditModal title={`Edit ${editing.name}`} closeDisabled={update.isPending} onRequestClose={closeEdit} actions={<>
      <button type="button" className="button button-light" onClick={closeEdit} disabled={update.isPending}>Cancel</button>
      <button type="submit" form="customer-edit-form" className="button button-dark" disabled={update.isPending}>{update.isPending ? "Saving…" : "Save Changes"}</button>
    </>}>
      {editError && <ErrorBanner message={editError} onRetry={() => setEditError("")} />}
      <form id="customer-edit-form" className="operation-form" onSubmit={(event) => {
        event.preventDefault();
        update.mutate({ id: editing.id, values: editForm });
      }}>
        <label>Customer name<input required minLength={2} maxLength={180} value={editForm.name} onChange={(event) => setEditForm({ ...editForm, name: event.target.value })} /></label>
        <label>Phone<input maxLength={40} value={editForm.phone} onChange={(event) => setEditForm({ ...editForm, phone: event.target.value })} /></label>
        <label>Email<input type="email" maxLength={254} value={editForm.email} onChange={(event) => setEditForm({ ...editForm, email: event.target.value })} /></label>
        <label>Address<input maxLength={500} value={editForm.address} onChange={(event) => setEditForm({ ...editForm, address: event.target.value })} /></label>
      </form>
    </RecordEditModal>}
    {deleteTarget && <RecordEditModal title="Delete customer?" closeDisabled={remove.isPending}
      onRequestClose={() => { if (!remove.isPending) { setDeleteTarget(null); setDeleteError(""); } }}
      actions={<>
        <button type="button" className="button button-light" onClick={() => { setDeleteTarget(null); setDeleteError(""); }} disabled={remove.isPending}>Cancel</button>
        <button type="button" className="button button-dark" onClick={() => remove.mutate(deleteTarget.id)} disabled={remove.isPending}>
          {remove.isPending ? "Deleting…" : "Delete customer"}
        </button>
      </>}>
      {deleteError && <ErrorBanner message={deleteError} onRetry={() => setDeleteError("")} />}
      <p className="operation-note">Delete {deleteTarget.name}? Customers linked to sales, held sales, or notifications cannot be deleted. Existing transaction history will never be removed.</p>
    </RecordEditModal>}
    <section className="panel operation-table-panel"><div className="products-toolbar"><div><div className="eyebrow">CUSTOMER DIRECTORY</div><h2>Customers</h2></div><label className="table-search"><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search name or phone" /></label></div>
      <div className="product-table-wrap"><table className="product-table"><thead><tr><th>CUSTOMER</th><th>PHONE</th><th>EMAIL</th><th>SALES</th><th>LIFETIME SALES</th>{(canCreate || canDelete) && <th>ACTIONS</th>}</tr></thead><tbody>{customers.data?.map((customer) => <tr key={customer.id}><td className="stock-cell">{customer.name}</td><td>{customer.phone ?? "—"}</td><td>{customer.email ?? "—"}</td><td>{customer.salesCount}</td><td className="price-cell">{money(customer.lifetimeValue)}</td>{(canCreate || canDelete) && <td className="row-actions">
        {canCreate && <button className="small-action" type="button" onClick={() => beginEdit(customer)}>Edit</button>}
        {canDelete && <button className="small-action small-action-danger" type="button" onClick={() => openDelete(customer)}>Delete</button>}
      </td>}</tr>)}</tbody></table>{!customers.isPending && !customers.data?.length && <EmptyState title="No customers found" detail="Register a customer or search by name or phone." />}</div>
    </section>
  </section>;
}
