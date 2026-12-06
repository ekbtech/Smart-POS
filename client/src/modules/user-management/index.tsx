import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useState } from "react";
import { useEffect } from "react";
import { api, getErrorMessage, type User } from "../../api";
import { SpreadsheetGrid } from "../../SpreadsheetGrid";
import { RecordModal as RecordEditModal } from "../../RecordModal";
import { EmptyState, ErrorBanner, LoadingRows, PageHeader } from "../../shared";

export function StaffPage({ user, view }: {
  user: User;
  view: "users-access" | "role-default" | "create-user" | "staff-accounts";
}) {
  const query = useQueryClient();
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [successNotice, setSuccessNotice] = useState("");
  const [branchId, setBranchId] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [page, setPage] = useState(1);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [activityId, setActivityId] = useState<number | null>(null);
  const [detailId, setDetailId] = useState<number | null>(null);
  const [resetId, setResetId] = useState<number | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [roleName, setRoleName] = useState("cashier");
  const [roleDraft, setRoleDraft] = useState<Record<string, boolean>>({});
  const emptyForm = () => ({
    name: "", email: "", username: "", password: "", role: "cashier",
    branchId: String(user.branchId), departmentId: "", employeeNumber: "",
    jobTitle: "", phone: "", hiredAt: "", defaultLanding: "",
    isActive: true, mustChangePassword: true,
  });
  const [form, setForm] = useState(emptyForm);
  const [moduleSelections, setModuleSelections] = useState<Record<string, boolean | null>>({});
  const [editSnapshot, setEditSnapshot] = useState<{
    form: ReturnType<typeof emptyForm>;
    moduleSelections: Record<string, boolean | null>;
  } | null>(null);
  type Module = { id: string; name: string; route: string; sortOrder: number };
  type Member = {
    id: number; name: string; email: string; username: string; isActive: boolean; createdAt: string;
    department: string | null; employeeNumber: string | null; jobTitle: string | null; phone: string | null;
    hiredAt: string | null; roles: string[]; lastLogin: string | null; defaultLanding: string | null;
    branchId: number; branch: string; permissionOverrides: Array<{ moduleId: string; allowed: boolean }>;
  };
  const pageSize = 25;
  const staff = useQuery({
    queryKey: ["staff", branchId, search, roleFilter, statusFilter, page, pageSize],
    enabled: view === "users-access" || view === "staff-accounts",
    queryFn: async () => (await api.get<{
      staff: Member[];
      pagination: { page: number; pageSize: number; total: number; totalPages: number };
    }>("/staff", { params: {
      ...(branchId ? { branchId: Number(branchId) } : { allBranches: true }),
      search, role: roleFilter, status: statusFilter, page, pageSize,
    } })).data,
  });
  useEffect(() => {
    const totalPages = staff.data?.pagination.totalPages;
    if (totalPages !== undefined && page > Math.max(1, totalPages)) setPage(Math.max(1, totalPages));
  }, [page, staff.data?.pagination.totalPages]);
  const departments = useQuery({
    queryKey: ["staff-departments"],
    queryFn: async () => (await api.get<{ departments: Array<{ id: number; name: string }> }>("/staff/departments")).data.departments,
  });
  const modules = useQuery({
    queryKey: ["access-modules"],
    queryFn: async () => (await api.get<{ modules: Module[] }>("/access/modules")).data.modules,
  });
  const branches = useQuery({
    queryKey: ["staff-branches"],
    queryFn: async () => (await api.get<{ branches: Array<{ id: number; name: string; code: string }> }>("/staff/branches")).data.branches,
  });
  const roles = useQuery({
    queryKey: ["access-roles"],
    queryFn: async () => (await api.get<{ roles: Array<{
      id: number; name: string; permissions: Array<{ moduleId: string; name: string; route: string; allowed: boolean }>;
    }> }>("/access/roles")).data.roles,
  });
  const roleDefaults = roles.data?.find((role) => role.name === form.role)?.permissions ?? [];
  const rolePermissions = roles.data?.find((role) => role.name === roleName)?.permissions ?? [];
  const activity = useQuery({
    queryKey: ["staff-activity", activityId],
    enabled: activityId !== null,
    queryFn: async () => (await api.get<{
      logins: Array<{ success: boolean; identifier: string | null; ipAddress: string | null; userAgent: string | null; createdAt: string }>;
      activity: Array<{ action: string; entityType: string | null; entityId: string | null; details: string | null; createdAt: string }>;
    }>(`/staff/${activityId}/activity`)).data,
  });
  const refresh = () => {
    void query.invalidateQueries({ queryKey: ["staff"] });
    void query.invalidateQueries({ queryKey: ["dashboard"] });
  };
  const save = useMutation({
    mutationFn: async (): Promise<void> => {
      const payload = {
        name: form.name, email: form.email, username: form.username, role: form.role,
        branchId: Number(form.branchId),
        ...(form.departmentId === "__preserve__" ? {} : { departmentId: form.departmentId ? Number(form.departmentId) : null }),
        employeeNumber: form.employeeNumber || null, jobTitle: form.jobTitle || "",
        phone: form.phone || "", hiredAt: form.hiredAt || null,
        defaultLanding: form.defaultLanding || null, isActive: form.isActive,
        modulePermissions: Object.entries(moduleSelections).map(([moduleId, allowed]) => ({ moduleId, allowed })),
      };
      if (editingId) {
        await api.put(`/staff/${editingId}`, payload);
      } else {
        await api.post("/staff", { ...payload, password: form.password, mustChangePassword: form.mustChangePassword });
      }
    },
    onSuccess: () => {
      const wasEditing = editingId !== null;
      setForm(emptyForm());
      setModuleSelections({});
      setEditingId(null);
      setEditSnapshot(null);
      setError("");
      setSuccessNotice(wasEditing ? "Staff account updated." : "Staff account created.");
      refresh();
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const setStatus = useMutation({
    mutationFn: ({ id, isActive }: { id: number; isActive: boolean }) => api.patch(`/staff/${id}/status`, { isActive }),
    onSuccess: (_response, variables) => {
      setError("");
      setSuccessNotice(`Staff account ${variables.isActive ? "activated" : "deactivated"}.`);
      refresh();
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const reset = useMutation({
    mutationFn: () => api.post(`/staff/${resetId}/password-reset`, { password: resetPassword }),
    onSuccess: () => { setResetId(null); setResetPassword(""); setError(""); },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const saveRole = useMutation({
    mutationFn: () => api.put(`/access/roles/${roleName}`, {
      permissions: rolePermissions.map((permission) => ({
        moduleId: permission.moduleId,
        allowed: roleDraft[permission.moduleId] ?? permission.allowed,
      })),
    }),
    onSuccess: () => {
      setError("");
      void query.invalidateQueries({ queryKey: ["access-roles"] });
      void query.invalidateQueries({ queryKey: ["staff"] });
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  const beginEdit = (member: Member) => {
    setEditingId(member.id);
    const nextForm = {
      name: member.name, email: member.email, username: member.username, password: "",
      role: member.roles[0] ?? "cashier", branchId: String(member.branchId),
      departmentId: member.department === null ? "" : String(departments.data?.find((department) => department.name === member.department)?.id ?? "__preserve__"),
      employeeNumber: member.employeeNumber ?? "",
      jobTitle: member.jobTitle ?? "", phone: member.phone ?? "", hiredAt: member.hiredAt ?? "",
      defaultLanding: member.defaultLanding ?? "", isActive: member.isActive, mustChangePassword: false,
    };
    const nextModuleSelections = Object.fromEntries(member.permissionOverrides.map(({ moduleId, allowed }) => [moduleId, allowed]));
    setForm(nextForm);
    setModuleSelections(nextModuleSelections);
    setEditSnapshot({ form: nextForm, moduleSelections: nextModuleSelections });
    setError("");
    setSuccessNotice("");
  };
  const cancelEdit = () => {
    if (save.isPending) return;
    if (editSnapshot && (JSON.stringify(form) !== JSON.stringify(editSnapshot.form)
      || JSON.stringify(moduleSelections) !== JSON.stringify(editSnapshot.moduleSelections))
      && !window.confirm("Discard your unsaved changes?")) return;
    setEditingId(null);
    setForm(emptyForm());
    setModuleSelections({});
    setEditSnapshot(null);
    setError("");
  };
  const currentRole = roles.data?.find((role) => role.name === form.role);
  const availableLandings = (modules.data ?? []).filter((module) => {
    if (module.id === "permissions" || module.id.startsWith("transaction_")) return false;
    const assigned = moduleSelections[module.id] ?? currentRole?.permissions.find((permission) => permission.moduleId === module.id)?.allowed;
    return Boolean(assigned);
  });
  const modulesLoading = modules.isPending || roles.isPending;
  const permissionsEditor = <div className="user-permission-editor">
    <div className="panel-heading"><div><div className="eyebrow">MODULE ACCESS</div><h3>Permissions for this user</h3></div><small>Inherit role, allow, or deny access.</small></div>
    {modulesLoading ? <LoadingRows /> : <div className="product-table-wrap spreadsheet-grid-wrap permission-grid-wrap">
      <SpreadsheetGrid className="permission-grid">
        <thead><tr><th>Module</th><th>Route</th><th>User Access</th></tr></thead>
        <tbody>{(modules.data ?? []).map((module) => {
          const selected = moduleSelections[module.id] ?? null;
          const fallback = roleDefaults.find((permission) => permission.moduleId === module.id)?.allowed ?? false;
          return <tr key={module.id}>
            <td>{module.name}</td><td>{module.route}</td>
            <td><select aria-label={`${module.name} access`} value={selected === null ? "" : selected ? "allow" : "deny"}
              disabled={form.role === "admin"}
              onChange={(event) => setModuleSelections({
                ...moduleSelections,
                [module.id]: event.target.value === "" ? null : event.target.value === "allow",
              })}>
              <option value="">Role default ({fallback ? "allow" : "deny"})</option><option value="allow">Allow</option><option value="deny">Deny</option>
            </select></td>
          </tr>;
        })}</tbody>
      </SpreadsheetGrid>
    </div>}
  </div>;
  const userAccessForm = <form id="staff-edit-account-form" className="operation-form staff-form"
    onSubmit={(event) => { event.preventDefault(); setError(""); save.mutate(); }}>
    <label>Default landing page<select value={form.defaultLanding} onChange={(event) => setForm({ ...form, defaultLanding: event.target.value })}>
      <option value="">Use role default</option>{availableLandings.map((module) => <option key={`${module.id}-${module.route}`} value={module.route}>{module.name}</option>)}
    </select></label>
    {permissionsEditor}
  </form>;
  const staffAccountForm = (isEdit: boolean) => <form
    id={isEdit ? "staff-edit-account-form" : undefined}
    className="operation-form staff-form"
    onSubmit={(event) => { event.preventDefault(); setError(""); save.mutate(); }}
  >
    <label>Full name<input required minLength={2} maxLength={150} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
    <label>Work email<input type="email" required maxLength={254} value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></label>
    <label>Username<input required minLength={4} maxLength={100} pattern="[A-Za-z0-9._-]+" value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })} /></label>
    {!isEdit && <label>Temporary password<input type="password" autoComplete="new-password" minLength={4} maxLength={200} required value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} /><small>At least 4 characters. The employee must change it after signing in.</small></label>}
    <label>Role<select value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value, defaultLanding: "" })}>{roles.data?.map((role) => <option key={role.name} value={role.name}>{role.name.replaceAll("_", " ")}</option>)}</select></label>
    <label>Branch<select value={form.branchId} onChange={(event) => setForm({ ...form, branchId: event.target.value })}>{branches.data?.map((branch) => <option key={branch.id} value={branch.id}>{branch.name} ({branch.code})</option>)}</select></label>
    <label>Department<select value={form.departmentId} onChange={(event) => setForm({ ...form, departmentId: event.target.value })}><option value="">Unassigned</option>{form.departmentId === "__preserve__" && <option value="__preserve__">Keep current department</option>}{departments.data?.map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}</select></label>
    <label>Employee number<input maxLength={50} value={form.employeeNumber} onChange={(event) => setForm({ ...form, employeeNumber: event.target.value })} /></label>
    <label>Job title<input maxLength={120} value={form.jobTitle} onChange={(event) => setForm({ ...form, jobTitle: event.target.value })} /></label>
    <label>Phone<input maxLength={40} value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} /></label>
    <label>Hire date<input type="date" value={form.hiredAt} onChange={(event) => setForm({ ...form, hiredAt: event.target.value })} /></label>
    <label>Default landing page<select value={form.defaultLanding} onChange={(event) => setForm({ ...form, defaultLanding: event.target.value })}><option value="">Use role default</option>{availableLandings.map((module) => <option key={`${module.id}-${module.route}`} value={module.route}>{module.name}</option>)}</select></label>
    {!isEdit && <label className="staff-checkbox"><input type="checkbox" checked={form.mustChangePassword} onChange={(event) => setForm({ ...form, mustChangePassword: event.target.checked })} /> Require password change at first sign-in</label>}
    <label className="staff-checkbox"><input type="checkbox" checked={form.isActive} onChange={(event) => setForm({ ...form, isActive: event.target.checked })} /> Account active</label>
    {permissionsEditor}
    {!isEdit && <button className="button button-dark" disabled={save.isPending || modulesLoading || branches.isPending}>
      {save.isPending ? "Saving…" : "Create user account"}
    </button>}
  </form>;
  const staffRows = staff.data?.staff ?? [];
  const selectedMember = staffRows.find((member) => member.id === detailId);
  const total = staff.data?.pagination.total ?? 0;
  const totalPages = staff.data?.pagination.totalPages ?? 0;
  const firstResult = total ? (page - 1) * pageSize + 1 : 0;
  const lastResult = Math.min(page * pageSize, total);
  const filterControls = <div className="staff-table-controls">
    <select value={branchId} onChange={(event) => { setBranchId(event.target.value); setPage(1); }} aria-label="Filter by branch">
      <option value="">All branches</option>{branches.data?.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
    </select>
    <label className="table-search"><Search size={15} /><input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder="Search name, username, email or number" /></label>
    {view === "staff-accounts" && <>
      <select value={roleFilter} onChange={(event) => { setRoleFilter(event.target.value); setPage(1); }} aria-label="Filter by role">
        <option value="">All roles</option>{roles.data?.map((role) => <option key={role.name} value={role.name}>{role.name.replaceAll("_", " ")}</option>)}
      </select>
      <select value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value); setPage(1); }} aria-label="Filter by account status">
        <option value="">All statuses</option><option value="true">Active</option><option value="false">Inactive</option>
      </select>
    </>}
  </div>;
  const paginationControls = <div className="staff-pagination">
    <span>Showing {firstResult}–{lastResult} of {total}</span>
    <div>
      <button className="small-action" type="button" disabled={page <= 1 || staff.isFetching}
        onClick={() => setPage((current) => Math.max(1, current - 1))}>Previous</button>
      <span>Page {totalPages ? page : 0} of {totalPages}</span>
      <button className="small-action" type="button" disabled={!totalPages || page >= totalPages || staff.isFetching}
        onClick={() => setPage((current) => current + 1)}>Next</button>
    </div>
  </div>;
  const title = {
    "users-access": "Users & Access",
    "role-default": "Role Default",
    "create-user": "Create User Account",
    "staff-accounts": "Staff Accounts",
  }[view];
  const details = {
    "users-access": "Manage individual workspace access and default landing pages.",
    "role-default": "Configure the default module permissions assigned to each role.",
    "create-user": "Create an account and assign its role, branch and initial access.",
    "staff-accounts": "Search, filter and manage existing staff accounts across branches.",
  }[view];
  return <section className="page-content operations-page">
    <PageHeader eyebrow="ACCESS CONTROL" title={title} detail={details} />
    {successNotice && <div role="status" className="success-banner"><span>{successNotice}</span><button type="button" onClick={() => setSuccessNotice("")}>Dismiss</button></div>}
    {error && editingId === null && resetId === null && <ErrorBanner message={error} onRetry={() => setError("")} />}
    {(staff.isError || departments.isError || modules.isError || branches.isError || roles.isError)
      && <ErrorBanner message={getErrorMessage(staff.error ?? departments.error ?? modules.error ?? branches.error ?? roles.error)} onRetry={() => {
        void staff.refetch(); void departments.refetch(); void modules.refetch(); void branches.refetch(); void roles.refetch();
      }} />}

    {view === "create-user" && <section className="panel operation-form-panel user-management-form">
      <div className="panel-heading"><div><div className="eyebrow">STAFF ONBOARDING</div><h2>Create a user account</h2></div></div>
      {staffAccountForm(false)}
    </section>}

    {view === "users-access" && <section className="panel operation-table-panel">
      <div className="products-toolbar"><div><div className="eyebrow">INDIVIDUAL ACCESS</div><h2>User permissions</h2></div>{filterControls}</div>
      {staff.isPending ? <LoadingRows /> : staffRows.length ? <div className="product-table-wrap"><table className="product-table">
        <thead><tr><th>EMPLOYEE</th><th>ROLE</th><th>BRANCH</th><th>ACCESS OVERRIDES</th><th>DEFAULT LANDING</th><th>ACTION</th></tr></thead>
        <tbody>{staffRows.map((member) => <tr key={member.id}>
          <td><div className="table-product-name"><span>{member.name.slice(0, 1).toUpperCase()}</span><div><strong>{member.name}</strong><small>{member.username} · {member.email}</small></div></div></td>
          <td>{member.roles.map((role) => role.replaceAll("_", " ").toUpperCase()).join(", ") || "NO ROLE"}</td>
          <td>{member.branch}</td>
          <td>{member.permissionOverrides.length ? `${member.permissionOverrides.length} custom` : "Role defaults"}</td>
          <td>{member.defaultLanding ?? "Role default"}</td>
          <td><button className="small-action" type="button" onClick={() => beginEdit(member)}>Manage Access</button></td>
        </tr>)}</tbody>
      </table></div> : <EmptyState title="No user accounts found" detail="Try changing the branch filter or search terms." />}
      {paginationControls}
    </section>}

    {view === "staff-accounts" && <section className="panel operation-table-panel">
      <div className="products-toolbar"><div><div className="eyebrow">STAFF DIRECTORY</div><h2>Registered staff</h2></div>{filterControls}</div>
      {staff.isPending ? <LoadingRows /> : staffRows.length ? <div className="product-table-wrap"><table className="product-table staff-accounts-table">
        <thead><tr><th>STAFF NAME</th><th>EMPLOYEE #</th><th>USERNAME</th><th>ROLE</th><th>BRANCH</th><th>STATUS</th><th>DATE CREATED</th><th>ACTIONS</th></tr></thead>
        <tbody>{staffRows.map((member) => <tr key={member.id}>
          <td><div className="table-product-name"><span>{member.name.slice(0, 1).toUpperCase()}</span><div><strong>{member.name}</strong><small>{member.email}</small></div></div></td>
          <td>{member.employeeNumber ?? "—"}</td><td className="sku-cell">{member.username}</td>
          <td>{member.roles.map((role) => role.replaceAll("_", " ").toUpperCase()).join(", ") || "NO ROLE"}</td>
          <td>{member.branch}</td>
          <td><span className={`product-status ${member.isActive ? "" : "status-low"}`}><i /> {member.isActive ? "ACTIVE" : "INACTIVE"}</span></td>
          <td>{new Date(member.createdAt).toLocaleDateString("en-KE")}</td>
          <td className="row-actions">
            <button className="small-action" type="button" onClick={() => setDetailId(detailId === member.id ? null : member.id)}>View</button>
            <button className="small-action" type="button" onClick={() => beginEdit(member)}>Edit</button>
            {member.id !== user.id && <button className={`small-action ${member.isActive ? "reject-action" : ""}`} type="button"
              onClick={() => setStatus.mutate({ id: member.id, isActive: !member.isActive })} disabled={setStatus.isPending}>
              {member.isActive ? "Deactivate" : "Activate"}
            </button>}
            <button className="small-action" type="button" onClick={() => {
              setActivityId(activityId === member.id ? null : member.id);
              void query.invalidateQueries({ queryKey: ["staff-activity", member.id] });
            }}>Activity</button>
            {member.id !== user.id && <button className="small-action" type="button" onClick={() => {
              setResetId(resetId === member.id ? null : member.id); setResetPassword("");
            }}>Reset password</button>}
          </td>
        </tr>)}</tbody>
      </table></div> : <EmptyState title="No staff accounts found" detail="Try changing the branch, role, status or search filters." />}
      {paginationControls}
      {selectedMember && <RecordEditModal title={selectedMember.name} onRequestClose={() => setDetailId(null)}
        actions={<button type="button" className="button button-light" onClick={() => setDetailId(null)}>Close</button>}>
        <section className="staff-detail-panel">
        <div className="eyebrow">STAFF PROFILE</div>
        <div className="staff-profile-grid">
          <div><span>Employee number</span><strong>{selectedMember.employeeNumber ?? "—"}</strong></div>
          <div><span>Username</span><strong>{selectedMember.username}</strong></div>
          <div><span>Email</span><strong>{selectedMember.email}</strong></div>
          <div><span>Role</span><strong>{selectedMember.roles.join(", ") || "No role"}</strong></div>
          <div><span>Branch</span><strong>{selectedMember.branch}</strong></div>
          <div><span>Department</span><strong>{selectedMember.department ?? "Unassigned"}</strong></div>
          <div><span>Job title</span><strong>{selectedMember.jobTitle ?? "—"}</strong></div>
          <div><span>Phone</span><strong>{selectedMember.phone ?? "—"}</strong></div>
          <div><span>Hire date</span><strong>{selectedMember.hiredAt ?? "—"}</strong></div>
          <div><span>Account status</span><strong>{selectedMember.isActive ? "Active" : "Inactive"}</strong></div>
          <div><span>Date created</span><strong>{new Date(selectedMember.createdAt).toLocaleString("en-KE")}</strong></div>
          <div><span>Last sign-in</span><strong>{selectedMember.lastLogin ? new Date(selectedMember.lastLogin).toLocaleString("en-KE") : "Never"}</strong></div>
          <div><span>Default landing page</span><strong>{selectedMember.defaultLanding ?? "Role default"}</strong></div>
          <div><span>Permission overrides</span><strong>{selectedMember.permissionOverrides.length || "Role defaults"}</strong></div>
        </div>
        </section>
      </RecordEditModal>}
      {resetId !== null && <RecordEditModal title="Reset staff password" onRequestClose={() => {
        if (reset.isPending) return;
        if (resetPassword && !window.confirm("Discard the new temporary password?")) return;
        setResetId(null);
        setResetPassword("");
        setError("");
      }} closeDisabled={reset.isPending} actions={<>
        <button type="button" className="button button-light" disabled={reset.isPending} onClick={() => {
          if (resetPassword && !window.confirm("Discard the new temporary password?")) return;
          setResetId(null);
          setResetPassword("");
          setError("");
        }}>Cancel</button>
        <button type="submit" form="staff-reset-form" className="button button-dark" disabled={reset.isPending}>
          {reset.isPending ? "Resetting…" : "Reset and require change"}
        </button>
      </>}>
        {error && <ErrorBanner message={error} onRetry={() => setError("")} />}
        <form id="staff-reset-form" className="staff-reset-form" onSubmit={(event) => { event.preventDefault(); setError(""); reset.mutate(); }}>
          <strong>Set a temporary password</strong><input type="password" minLength={4} maxLength={200} required autoComplete="new-password" value={resetPassword} onChange={(event) => setResetPassword(event.target.value)} placeholder="At least 4 characters" />
        </form>
      </RecordEditModal>}
      {activityId !== null && <RecordEditModal title={`${staffRows.find((member) => member.id === activityId)?.name ?? "Staff"} account history`}
        onRequestClose={() => setActivityId(null)}
        actions={<button type="button" className="button button-light" onClick={() => setActivityId(null)}>Close</button>}>
        <div className="staff-activity-panel">
        <div className="eyebrow">ACCOUNT HISTORY</div>
        {activity.isPending ? <LoadingRows /> : activity.isError ? <ErrorBanner message={getErrorMessage(activity.error)} onRetry={() => void activity.refetch()} /> : <div className="staff-activity-grid">
          <div><strong>Login history</strong>{activity.data?.logins.map((entry, index) => <p key={`${entry.createdAt}-${index}`}><span className={entry.success ? "activity-success" : "activity-failed"}>{entry.success ? "Success" : "Failed"}</span> · {entry.identifier ?? "unknown"} · {new Date(entry.createdAt).toLocaleString("en-KE")} {entry.ipAddress ? `· ${entry.ipAddress}` : ""}</p>)}</div>
          <div><strong>Recent activity</strong>{activity.data?.activity.map((entry, index) => <p key={`${entry.createdAt}-${index}`}>{entry.action} · {new Date(entry.createdAt).toLocaleString("en-KE")}</p>)}</div>
        </div>}
        </div>
      </RecordEditModal>}
    </section>}

    {view === "role-default" && <section className="panel operation-table-panel role-management-panel">
      <div className="products-toolbar"><div><div className="eyebrow">ROLE-BASED ACCESS</div><h2>Default role permissions</h2></div>
        <select value={roleName} onChange={(event) => { setRoleName(event.target.value); setRoleDraft({}); }} aria-label="Select role">{roles.data?.map((role) => <option key={role.name} value={role.name}>{role.name.replaceAll("_", " ")}</option>)}</select>
      </div>
      <p className="role-management-note">User-specific allow or deny settings override these defaults. Transaction History access is granted per user, not by role. Administrator access cannot be reduced here.</p>
      {roles.isPending ? <LoadingRows /> : <div className="product-table-wrap spreadsheet-grid-wrap permission-grid-wrap">
        <SpreadsheetGrid className="permission-grid">
          <thead><tr><th>Module</th><th>Route</th><th>Allowed</th></tr></thead>
          <tbody>{rolePermissions.map((permission) => <tr key={permission.moduleId}>
            <td>{permission.name}</td><td>{permission.route}</td><td>
              <input aria-label={`${permission.name} allowed`} type="checkbox" checked={roleDraft[permission.moduleId] ?? permission.allowed}
                disabled={roleName === "admin" || permission.moduleId === "sales" || permission.moduleId.startsWith("transaction_")}
                onChange={(event) => setRoleDraft({ ...roleDraft, [permission.moduleId]: event.target.checked })} />
            </td>
          </tr>)}</tbody>
        </SpreadsheetGrid>
      </div>}
      <button className="button button-dark" disabled={saveRole.isPending || roleName === "admin" || roles.isPending} onClick={() => saveRole.mutate()}>
        {roleName === "admin" ? "Administrator defaults are locked" : saveRole.isPending ? "Saving…" : "Save role permissions"}
      </button>
    </section>}

    {editingId !== null && (view === "staff-accounts" || view === "users-access") && <RecordEditModal
      title={view === "users-access" ? "Manage user access" : "Edit staff account"}
      className="staff-edit-modal"
      closeDisabled={save.isPending}
      onRequestClose={cancelEdit}
      actions={<>
        <button className="button button-light" type="button" onClick={cancelEdit} disabled={save.isPending}>Cancel</button>
        <button className="button button-dark" type="submit" form="staff-edit-account-form"
          disabled={save.isPending || modulesLoading || branches.isPending}>
          {save.isPending ? "Saving…" : view === "users-access" ? "Save Access" : "Save Changes"}
        </button>
      </>}
    >
      <div className="user-management-form">
        {error && <ErrorBanner message={error} onRetry={() => setError("")} />}
        {view === "users-access" ? userAccessForm : staffAccountForm(true)}
      </div>
    </RecordEditModal>}
  </section>;
}
