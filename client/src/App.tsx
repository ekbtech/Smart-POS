import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, ArrowLeftRight, Boxes, ChevronDown, Command, LayoutDashboard, LogOut, Menu, Settings as SettingsIcon, ShoppingBasket, TrendingUp, X, Users, Truck, Banknote, ReceiptText, Smartphone } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { useEffect } from "react";
import { Link, Navigate, NavLink, Outlet, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { ReactNode } from "react";
import { z } from "zod";
import { api, getErrorMessage, type IdleScreenSettings, type User } from "./api";
import { IdleScreen } from "./IdleScreen";
import { NavigationLoadingOverlay, PageLoadErrorBoundary, StationeryLoadingScreen } from "./StationeryLoadingScreen";
import { AccessDeniedPage, canCreateManualPurchaseOrder } from "./shared";

const DashboardPage = lazy(() => import("./modules/dashboard").then(({ DashboardPage }) => ({ default: DashboardPage })));
const AddProductsPage = lazy(() => import("./modules/products/AddProductsPage").then(({ AddProductsPage }) => ({ default: AddProductsPage })));
const ProductListPage = lazy(() => import("./modules/products/ProductListPage").then(({ ProductListPage }) => ({ default: ProductListPage })));
const InventoryPage = lazy(() => import("./modules/inventory").then(({ InventoryPage }) => ({ default: InventoryPage })));
const SuppliersPage = lazy(() => import("./modules/suppliers").then(({ SuppliersPage }) => ({ default: SuppliersPage })));
const PurchasesPage = lazy(() => import("./modules/purchases").then(({ PurchasesPage }) => ({ default: PurchasesPage })));
const StaffPage = lazy(() => import("./modules/user-management").then(({ StaffPage }) => ({ default: StaffPage })));
const CustomersPage = lazy(() => import("./modules/customers").then(({ CustomersPage }) => ({ default: CustomersPage })));
const ShiftsPage = lazy(() => import("./modules/cashier-management").then(({ ShiftsPage }) => ({ default: ShiftsPage })));
const ExpensesPage = lazy(() => import("./modules/expenses").then(({ ExpensesPage }) => ({ default: ExpensesPage })));
const SalesPage = lazy(() => import("./modules/sales").then(({ SalesPage }) => ({ default: SalesPage })));
const ComparisonsPage = lazy(() => import("./modules/reports").then(({ ComparisonsPage }) => ({ default: ComparisonsPage })));
const DailyEvaluationPage = lazy(() => import("./modules/reports").then(({ DailyEvaluationPage }) => ({ default: DailyEvaluationPage })));
const ReportsPage = lazy(() => import("./modules/reports").then(({ ReportsPage }) => ({ default: ReportsPage })));
const MobileScannerPage = lazy(() => import("./modules/scanner").then(({ MobileScannerPage }) => ({ default: MobileScannerPage })));
const MpesaPaymentsPage = lazy(() => import("./modules/pos").then(({ MpesaPaymentsPage }) => ({ default: MpesaPaymentsPage })));
const PosEntryPage = lazy(() => import("./modules/pos").then(({ PosEntryPage }) => ({ default: PosEntryPage })));
const BackupsPage = lazy(() => import("./modules/settings").then(({ BackupsPage }) => ({ default: BackupsPage })));
const BranchesPage = lazy(() => import("./modules/settings").then(({ BranchesPage }) => ({ default: BranchesPage })));
const ElectronicReceiptsPage = lazy(() => import("./modules/settings").then(({ ElectronicReceiptsPage }) => ({ default: ElectronicReceiptsPage })));
const NotificationsPage = lazy(() => import("./modules/settings").then(({ NotificationsPage }) => ({ default: NotificationsPage })));
const OfflineSyncPage = lazy(() => import("./modules/settings").then(({ OfflineSyncPage }) => ({ default: OfflineSyncPage })));
const PriceHistoryPage = lazy(() => import("./modules/settings").then(({ PriceHistoryPage }) => ({ default: PriceHistoryPage })));
const RecycleBinPage = lazy(() => import("./modules/settings").then(({ RecycleBinPage }) => ({ default: RecycleBinPage })));
const PrinterManagementPage = lazy(() => import("./modules/settings/PrinterManagementPage").then(({ PrinterManagementPage }) => ({ default: PrinterManagementPage })));
const IdleScreenSettingsPage = lazy(() => import("./modules/settings/IdleScreenSettingsPage").then(({ IdleScreenSettingsPage }) => ({ default: IdleScreenSettingsPage })));
const CashierMonitoringPage = lazy(() => import("./CashierMonitoringPage"));

function PermissionRoute({ module, user, children }: { module: string; user: User; children: ReactNode }) {
  if (user.modules?.includes(module)) return <>{children}</>;
  const landing = getLandingPath(user);
  return landing === window.location.pathname
    ? <AccessDeniedPage />
    : <Navigate to={landing} replace />;
}

function hasTransactionHistoryAccess(user: User): boolean {
  return user.roles.includes("admin")
    || user.modules?.includes("transaction_own") === true
    || user.modules?.includes("transaction_all") === true;
}

const settingsSections = [
  { module: "notifications", path: "/settings/notifications", label: "Notifications" },
  { module: "permissions", path: "/settings/user-management", label: "User Management" },
  { module: "branches", path: "/settings/branches", label: "Branches" },
  { module: "price_history", path: "/settings/price-history", label: "Price History" },
  { module: "backups", path: "/settings/backups", label: "Backups" },
  { module: "sync_monitor", path: "/settings/offline-sync", label: "Offline Sync" },
  { module: "printer_settings", path: "/settings/printers", label: "Printers" },
  { module: "recycle_bin", path: "/settings/recycle-bin", label: "Recycle Bin" },
  { module: "idle_screen", path: "/settings/idle-screen", label: "Idle Screen" },
] as const;

function canAccessSettingsSection(user: User, module: string): boolean {
  if (module === "idle_screen") return user.roles.includes("admin");
  if (module === "printer_settings") return user.roles.includes("admin");
  if (module === "recycle_bin") return user.roles.includes("admin");
  if (module === "branches") return user.roles.includes("admin") && user.modules?.includes("branches") === true;
  return user.modules?.includes(module) === true
    && (module !== "permissions" || user.roles.includes("admin"));
}

function canAccessSettings(user: User): boolean {
  return settingsSections.some(({ module }) => canAccessSettingsSection(user, module));
}

function getLandingPath(user: User): string {
  const routeMap: Record<string, string> = {
    dashboard: "/", pos: "/pos", sales: "/sales", products: "/products/add",
    inventory: "/inventory/on-hand", purchases: "/purchases",
    suppliers: "/business-partners/suppliers", customers: "/business-partners/customers",
    expenses: "/expenses", shifts: "/shifts",
    reports: "/reports",
    notifications: "/settings/notifications", permissions: "/settings/user-management",
    branches: "/settings/branches",
    price_history: "/settings/price-history", backups: "/settings/backups",
    sync_monitor: "/settings/offline-sync", recycle_bin: "/settings/recycle-bin",
    idle_screen: "/settings/idle-screen",
  };
  if (user.roles.includes("cashier")) {
    return user.modules?.includes("pos") ? "/pos" : "/access-denied";
  }
  if (user.roles.includes("admin") && user.modules?.includes("dashboard")) return "/";
  const legacyLandingPaths: Record<string, string> = {
    "/customers": "/business-partners/customers", "/suppliers": "/business-partners/suppliers",
    "/staff": "/settings/user-management", "/notifications": "/settings/notifications",
    "/branches": "/settings/branches",
    "/price-history": "/settings/price-history", "/backups": "/settings/backups",
    "/sync-monitor": "/settings/offline-sync",
  };
  const landing = user.defaultLanding ? legacyLandingPaths[user.defaultLanding] ?? user.defaultLanding : undefined;
  if (landing && Object.entries(routeMap).some(([moduleId, route]) =>
    route === landing && user.modules?.includes(moduleId)
      && (moduleId !== "permissions" || user.roles.includes("admin"))
      && (moduleId !== "sales" || hasTransactionHistoryAccess(user)))) return landing;
  const fallback = user.modules?.find((moduleId) =>
    routeMap[moduleId] && (moduleId !== "permissions" || user.roles.includes("admin"))
      && (moduleId !== "sales" || hasTransactionHistoryAccess(user)));
  return fallback ? routeMap[fallback]! : "/access-denied";
}

const workspaceNavigationItems = [
  { module: "dashboard", route: "/", label: "Overview", icon: <LayoutDashboard size={18} aria-hidden="true" /> },
  { module: "pos", route: "/pos", label: "Point of sale", icon: <ShoppingBasket size={18} aria-hidden="true" /> },
  { module: "mpesa_payments", route: "/mpesa-payments", label: "M-Pesa Payments", icon: <Smartphone size={18} aria-hidden="true" /> },
  { module: "products", route: "/products", label: "Products", icon: <Boxes size={18} aria-hidden="true" /> },
  { module: "inventory", route: "/inventory", label: "Inventory", icon: <ArrowLeftRight size={18} aria-hidden="true" /> },
  { module: "purchases", route: "/purchases", label: "Purchasing", icon: <Truck size={18} aria-hidden="true" /> },
  { module: "business_partners", route: "/business-partners", label: "Business Partners", icon: <Users size={18} aria-hidden="true" /> },
  { module: "shifts", route: "/shifts", label: "Cashier shifts", icon: <Banknote size={18} aria-hidden="true" /> },
  { module: "cashier_monitoring", route: "/cashier-monitor", label: "Live cashiers", icon: <Activity size={18} aria-hidden="true" /> },
  { module: "expenses", route: "/expenses", label: "Expenses", icon: <ReceiptText size={18} aria-hidden="true" /> },
  { module: "reports", route: "/reports", label: "Reports", icon: <TrendingUp size={18} aria-hidden="true" /> },
  { module: "sales", route: "/sales", label: "Transaction History", icon: <ReceiptText size={18} aria-hidden="true" /> },
  { module: "settings", route: "/settings", label: "Settings", icon: <SettingsIcon size={18} aria-hidden="true" /> },
  { module: "receipts", route: "/receipts", label: "E-receipts", icon: <ReceiptText size={18} aria-hidden="true" /> },
] as const;

const purchasingNavigationItems = [
  { route: "/purchases/approvals", label: "Purchase Approvals" },
  { route: "/purchases/notifications", label: "Notifications" },
  { route: "/purchases/manual-order", label: "Create Manual Draft Order" },
  { route: "/purchases/orders", label: "Purchase Orders" },
] as const;

const inventoryNavigationItems = [
  { route: "/inventory/on-hand", label: "On-hand Inventory" },
  { route: "/inventory/expiring", label: "Expiring Batches", requiresManagement: true },
  { route: "/inventory/transfers", label: "Inter-branch Transfers", requiresManagement: true },
  { route: "/inventory/counts", label: "Stock Counts", requiresManagement: true },
  { route: "/inventory/movements", label: "Recent Movements" },
] as const;

const shiftNavigationItems = [
  { route: "/shifts/overview", label: "Overview" },
  { route: "/shifts/open", label: "Open Shift" },
  { route: "/shifts/active", label: "Active Shifts" },
  { route: "/shifts/cash-movements", label: "Cash Movements" },
  { route: "/shifts/reconciliation", label: "Reconciliation" },
  { route: "/shifts/history", label: "Shift History" },
] as const;

type WorkspaceNavigationNode = {
  id: string;
  route: string;
  label: string;
  icon?: ReactNode;
  shortcut?: boolean;
  children?: WorkspaceNavigationNode[];
};

function isWorkspaceRouteActive(pathname: string, route: string): boolean {
  return route === "/" ? pathname === "/" : pathname === route || pathname.startsWith(`${route}/`);
}

function getWorkspaceNavigationChildren(module: string, user: User): WorkspaceNavigationNode[] {
  const leaves = (items: ReadonlyArray<{ route: string; label: string }>) =>
    items.map((item) => ({ ...item, id: item.route }));
  if (module === "products") return leaves([
    ...(canManageProducts(user) ? [{ route: "/products/add", label: "Add Products" }] : []),
    { route: "/products/list", label: "List of Products" },
  ]);
  if (module === "inventory") {
    const canManageInventory = user.roles.some((role) => ["admin", "manager", "inventory_manager"].includes(role));
    return leaves(inventoryNavigationItems.filter((item) => !("requiresManagement" in item) || canManageInventory));
  }
  if (module === "purchases") {
    return leaves(purchasingNavigationItems.filter((item) =>
      item.route !== "/purchases/manual-order" || canCreateManualPurchaseOrder(user)));
  }
  if (module === "business_partners") {
    return leaves([
      ...(user.modules?.includes("customers") ? [{ route: "/business-partners/customers", label: "Customers" }] : []),
      ...(user.modules?.includes("suppliers") ? [{ route: "/business-partners/suppliers", label: "Suppliers" }] : []),
    ]);
  }
  if (module === "shifts") return leaves(shiftNavigationItems);
  if (module === "reports") return leaves([
    { route: "/reports", label: "Overview" },
    { route: "/reports/daily", label: "Daily Evaluation" },
    { route: "/reports/comparisons", label: "Comparisons" },
  ]);
  if (module === "settings") {
    return settingsSections.filter(({ module: section }) => canAccessSettingsSection(user, section)).map((section) => ({
      id: `settings-${section.module}`,
      route: section.path,
      label: section.label,
      ...(section.module === "permissions" ? {
        children: [
          { id: "settings-users-access", route: "/settings/user-management/users-access", label: "Users & Access" },
          { id: "settings-role-default", route: "/settings/user-management/role-default", label: "Role Default" },
          { id: "settings-create-user", route: "/settings/user-management/create-user", label: "Create User Account" },
          { id: "settings-staff-accounts", route: "/settings/user-management/staff-accounts", label: "Staff Accounts" },
        ],
      } : {}),
    }));
  }
  return [];
}

function getWorkspaceNavigationTree(user: User): WorkspaceNavigationNode[] {
  return workspaceNavigationItems.flatMap((item) => {
    const allowed = item.module === "business_partners"
      ? user.modules?.some((module) => module === "customers" || module === "suppliers") === true
      : item.module === "settings"
        ? canAccessSettings(user)
        : item.module === "mpesa_payments"
          ? user.modules?.includes("pos") === true && user.roles.some((role) => ["admin", "manager", "cashier"].includes(role))
          : user.modules?.includes(item.module) === true;
    if (!allowed
      || (item.module === "cashier_monitoring" && !user.roles.some((role) => ["admin", "manager"].includes(role)))
      || (item.module === "sales" && !hasTransactionHistoryAccess(user))
      || (item.module === "reports" && !user.roles.some((role) => ["admin", "manager", "accountant"].includes(role)))) return [];
    return [{
      id: item.module,
      route: item.route,
      label: item.label,
      icon: item.icon,
      ...(item.module === "pos" ? { shortcut: true } : {}),
      children: getWorkspaceNavigationChildren(item.module, user),
    }];
  });
}

function getExpandedNavigationParents(nodes: WorkspaceNavigationNode[], pathname: string): Set<string> {
  const expanded = new Set<string>();
  const visit = (node: WorkspaceNavigationNode): boolean => {
    const active = isWorkspaceRouteActive(pathname, node.route);
    const activeDescendant = node.children?.some(visit) ?? false;
    if (node.children?.length && (active || activeDescendant)) expanded.add(node.id);
    return active || activeDescendant;
  };
  nodes.forEach(visit);
  return expanded;
}

function WorkspaceNavigation({
  user, className, linkClassName, id, showShortcuts = false, onNavigate, topLevelOnly = false,
}: {
  user: User; className: string; linkClassName: string; id?: string;
  showShortcuts?: boolean; onNavigate?: () => void; topLevelOnly?: boolean;
}) {
  const location = useLocation();
  const nodes = getWorkspaceNavigationTree(user);
  const [expanded, setExpanded] = useState(() => getExpandedNavigationParents(nodes, location.pathname));
  const permissionKey = `${user.modules?.join(",") ?? ""}:${user.roles.join(",")}`;
  useEffect(() => {
    const activeParents = getExpandedNavigationParents(nodes, location.pathname);
    setExpanded((current) => new Set([...current, ...activeParents]));
  }, [location.pathname, permissionKey]);
  const toggle = (id: string) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const renderNode = (node: WorkspaceNavigationNode, depth = 0): ReactNode => {
    const isActive = isWorkspaceRouteActive(location.pathname, node.route);
    if (node.children?.length) {
      const isExpanded = expanded.has(node.id);
      return <div className={`nav-group nav-group-depth-${depth}`} key={node.id}>
        <button
          type="button"
          className={`${linkClassName} nav-parent${isActive ? " active" : ""}`}
          onClick={() => toggle(node.id)}
          aria-expanded={isExpanded}
          aria-controls={`nav-submenu-${node.id}`}
          aria-current={isActive ? "page" : undefined}
          title={node.label}
        >
          {node.icon}<span>{node.label}</span>
          {showShortcuts && node.shortcut && <span className="nav-shortcut">F2</span>}
          <ChevronDown className="nav-chevron" size={15} aria-hidden="true" />
        </button>
        <div
          id={`nav-submenu-${node.id}`}
          className={`nav-submenu-clip${isExpanded ? " is-expanded" : ""}`}
          aria-hidden={!isExpanded}
          inert={!isExpanded}
        >
          <div className="nav-submenu">
            {node.children.map((child) => renderNode(child, depth + 1))}
          </div>
        </div>
      </div>;
    }
    return <NavLink
      key={node.id}
      to={node.route}
      end
      onClick={onNavigate}
      aria-label={node.label}
      title={node.label}
      className={({ isActive: linkIsActive }) =>
        `${linkClassName}${depth ? " nav-subitem" : ""}${linkIsActive ? " active" : ""}`}
    >
      {depth === 0 && node.icon}<span>{node.label}</span>
      {showShortcuts && node.shortcut && <span className="nav-shortcut">F2</span>}
    </NavLink>;
  };
  if (topLevelOnly) return (
    <nav className={className} id={id} aria-label="Workspace navigation">
      {nodes.map((node) => <NavLink
        key={node.id}
        to={node.route}
        end={node.route === "/"}
        onClick={onNavigate}
        aria-label={node.label}
        title={node.label}
        className={({ isActive }) => `${linkClassName}${isActive ? " active" : ""}`}
      >
        {node.icon}<span>{node.label}</span>
        {showShortcuts && node.shortcut && <span className="nav-shortcut">F2</span>}
      </NavLink>)}
    </nav>
  );
  return (
    <nav className={className} id={id} aria-label="Workspace navigation">
      {nodes.map((node) => renderNode(node))}
    </nav>
  );
}

function LandingRoute({ user }: { user: User }) {
  const landing = getLandingPath(user);
  if (landing === "/") {
    return <PermissionRoute module="dashboard" user={user}><DashboardPage user={user} /></PermissionRoute>;
  }
  if (landing === "/access-denied") return <AccessDeniedPage />;
  return <Navigate to={landing} replace />;
}

function App() {
  if (window.location.pathname === "/mobile-scanner") {
    return <Suspense fallback={<StationeryLoadingScreen />}><MobileScannerPage /></Suspense>;
  }
  return <AuthenticatedApp />;
}

function AuthenticatedApp() {
  const query = useQueryClient();
  const location = useLocation();
  const me = useQuery({
    queryKey: ["me"],
    queryFn: async () => (await api.get<{ user: User }>("/auth/me")).data.user,
  });
  if (me.isPending) return <StationeryLoadingScreen />;
  if (!me.data) return <LoginPage onLogin={(user) => {
    query.setQueryData(["me"], user);
  }} />;
  if (me.data.mustChangePassword) return <ChangePasswordPage />;
  return (
    <PageLoadErrorBoundary key={location.pathname}>
      <Suspense fallback={<StationeryLoadingScreen />}>
        <Routes>
          <Route element={<AppShell user={me.data} />}>
            <Route index element={<LandingRoute user={me.data} />} />
            <Route path="/pos" element={<PermissionRoute module="pos" user={me.data}><PosEntryPage user={me.data} /></PermissionRoute>} />
            <Route path="/mpesa-payments" element={me.data.modules?.includes("pos")
              && me.data.roles.some((role) => ["admin", "manager", "cashier"].includes(role))
              ? <MpesaPaymentsPage user={me.data} />
              : <AccessDeniedPage />} />
            <Route path="/products" element={<PermissionRoute module="products" user={me.data}><ProductsLayout user={me.data} /></PermissionRoute>}>
              <Route index element={<Navigate to={canManageProducts(me.data) ? "/products/add" : "/products/list"} replace />} />
              <Route path="add" element={canManageProducts(me.data)
                ? <AddProductsPage user={me.data} />
                : <AccessDeniedPage />} />
              <Route path="list" element={<ProductListPage user={me.data} />} />
            </Route>
            <Route path="/inventory" element={<PermissionRoute module="inventory" user={me.data}><InventoryLayout user={me.data} /></PermissionRoute>}>
              <Route index element={<Navigate to="on-hand" replace />} />
              <Route path="on-hand" element={<InventoryPage user={me.data} view="on-hand" />} />
              <Route path="expiring" element={<InventoryPage user={me.data} view="expiring" />} />
              <Route path="transfers" element={<InventoryPage user={me.data} view="transfers" />} />
              <Route path="counts" element={<InventoryPage user={me.data} view="counts" />} />
              <Route path="movements" element={<InventoryPage user={me.data} view="movements" />} />
            </Route>
            <Route path="/purchases" element={<PermissionRoute module="purchases" user={me.data}><PurchasingLayout user={me.data} /></PermissionRoute>}>
              <Route index element={<Navigate to="approvals" replace />} />
              <Route path="approvals" element={<PurchasesPage user={me.data} view="approvals" />} />
              <Route path="notifications" element={<PurchasesPage user={me.data} view="notifications" />} />
              <Route path="manual-order" element={canCreateManualPurchaseOrder(me.data)
                ? <PurchasesPage user={me.data} view="manual-order" />
                : <AccessDeniedPage />} />
              <Route path="orders" element={<PurchasesPage user={me.data} view="orders" />} />
            </Route>
            <Route path="/business-partners" element={<BusinessPartnersLayout user={me.data} />}>
              <Route index element={<BusinessPartnersLanding user={me.data} />} />
              <Route path="customers" element={<PermissionRoute module="customers" user={me.data}><CustomersPage user={me.data} /></PermissionRoute>} />
              <Route path="suppliers" element={<PermissionRoute module="suppliers" user={me.data}><SuppliersPage user={me.data} /></PermissionRoute>} />
            </Route>
            <Route path="/customers" element={<Navigate to="/business-partners/customers" replace />} />
            <Route path="/suppliers" element={<Navigate to="/business-partners/suppliers" replace />} />
            <Route path="/shifts" element={<PermissionRoute module="shifts" user={me.data}><ShiftsLayout /></PermissionRoute>}>
              <Route index element={<Navigate to="overview" replace />} />
              <Route path="overview" element={<ShiftsPage user={me.data} view="overview" />} />
              <Route path="open" element={<ShiftsPage user={me.data} view="open" />} />
              <Route path="active" element={<ShiftsPage user={me.data} view="active" />} />
              <Route path="cash-movements" element={<ShiftsPage user={me.data} view="cash-movements" />} />
              <Route path="reconciliation" element={<ShiftsPage user={me.data} view="reconciliation" />} />
              <Route path="history" element={<ShiftsPage user={me.data} view="history" />} />
            </Route>
            <Route path="/cashier-monitor" element={me.data.modules?.includes("cashier_monitoring") && me.data.roles.some((role) => ["admin", "manager"].includes(role))
              ? <Suspense fallback={<StationeryLoadingScreen />}><CashierMonitoringPage user={me.data} /></Suspense>
              : <AccessDeniedPage />} />
            <Route path="/expenses" element={<PermissionRoute module="expenses" user={me.data}><ExpensesPage user={me.data} /></PermissionRoute>} />
            <Route path="/reports" element={<PermissionRoute module="reports" user={me.data}><ReportsLayout user={me.data} /></PermissionRoute>}>
              <Route index element={<ReportsPage user={me.data} />} />
              <Route path="daily" element={<DailyEvaluationPage user={me.data} />} />
              <Route path="comparisons" element={<ComparisonsPage />} />
            </Route>
            <Route path="/comparisons" element={<Navigate to="/reports/comparisons" replace />} />
            <Route path="/sales" element={me.data.modules?.includes("sales") && hasTransactionHistoryAccess(me.data)
              ? <SalesPage user={me.data} />
              : <AccessDeniedPage />} />
            <Route path="/branches" element={<Navigate to="/settings/branches" replace />} />
            <Route path="/settings" element={<SettingsLayout user={me.data} />}>
              <Route index element={<SettingsLanding user={me.data} />} />
              <Route path="notifications" element={<PermissionRoute module="notifications" user={me.data}><NotificationsPage user={me.data} /></PermissionRoute>} />
              <Route path="user-management" element={<AdminPermissionRoute user={me.data}><UserManagementLayout /></AdminPermissionRoute>}>
                <Route index element={<Navigate to="users-access" replace />} />
                <Route path="users-access" element={<StaffPage key="users-access" user={me.data} view="users-access" />} />
                <Route path="role-default" element={<StaffPage key="role-default" user={me.data} view="role-default" />} />
                <Route path="create-user" element={<StaffPage key="create-user" user={me.data} view="create-user" />} />
                <Route path="staff-accounts" element={<StaffPage key="staff-accounts" user={me.data} view="staff-accounts" />} />
              </Route>
              <Route path="price-history" element={<PermissionRoute module="price_history" user={me.data}><PriceHistoryPage /></PermissionRoute>} />
              <Route path="backups" element={<PermissionRoute module="backups" user={me.data}><BackupsPage /></PermissionRoute>} />
              <Route path="offline-sync" element={<PermissionRoute module="sync_monitor" user={me.data}><OfflineSyncPage /></PermissionRoute>} />
              <Route path="printers" element={<AdminRoleRoute user={me.data}><PrinterManagementPage /></AdminRoleRoute>} />
              <Route path="recycle-bin" element={<AdminRoleRoute user={me.data}><RecycleBinPage /></AdminRoleRoute>} />
              <Route path="idle-screen" element={<AdminRoleRoute user={me.data}><IdleScreenSettingsPage /></AdminRoleRoute>} />
              <Route path="branches" element={<PermissionRoute module="branches" user={me.data}><AdminRoleRoute user={me.data}><BranchesPage /></AdminRoleRoute></PermissionRoute>} />
            </Route>
            <Route path="/staff" element={<Navigate to="/settings/user-management" replace />} />
            <Route path="/notifications" element={<Navigate to="/settings/notifications" replace />} />
            <Route path="/price-history" element={<Navigate to="/settings/price-history" replace />} />
            <Route path="/backups" element={<Navigate to="/settings/backups" replace />} />
            <Route path="/sync-monitor" element={<Navigate to="/settings/offline-sync" replace />} />
            <Route path="/receipts" element={<PermissionRoute module="receipts" user={me.data}><ElectronicReceiptsPage user={me.data} /></PermissionRoute>} />
            <Route path="/access-denied" element={<AccessDeniedPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </Suspense>
    </PageLoadErrorBoundary>
  );
}

function AdminPermissionRoute({ user, children }: { user: User; children: ReactNode }) {
  if (user.roles.includes("admin") && user.modules?.includes("permissions")) return <>{children}</>;
  return <AccessDeniedPage />;
}

function AdminRoleRoute({ user, children }: { user: User; children: ReactNode }) {
  if (user.roles.includes("admin")) return <>{children}</>;
  return <AccessDeniedPage />;
}

function ReportsLayout({ user }: { user: User }) {
  if (!user.roles.some((role) => ["admin", "manager", "accountant"].includes(role))) return <AccessDeniedPage />;
  return <div className="reports-workspace">
    <nav className="staff-tabs settings-tabs reports-tabs" aria-label="Reports sections">
      <NavLink to="/reports" end>Overview</NavLink>
      <NavLink to="/reports/daily">Daily Evaluation</NavLink>
      <NavLink to="/reports/comparisons">Comparisons</NavLink>
    </nav>
    <Outlet />
  </div>;
}

function SettingsLayout({ user }: { user: User }) {
  if (!canAccessSettings(user)) return <AccessDeniedPage />;
  return (
    <div className="settings-workspace">
      <nav className="staff-tabs settings-tabs" aria-label="Settings sections">
        {settingsSections.filter(({ module }) => canAccessSettingsSection(user, module)).map((section) => (
          <NavLink key={section.module} to={section.path} end={section.module !== "permissions"}>{section.label}</NavLink>
        ))}
      </nav>
      <Outlet />
    </div>
  );
}

function UserManagementLayout() {
  const sections = [
    { path: "users-access", label: "Users & Access" },
    { path: "role-default", label: "Role Default" },
    { path: "create-user", label: "Create User Account" },
    { path: "staff-accounts", label: "Staff Accounts" },
  ];
  return <div className="user-management-workspace">
    <nav className="staff-tabs settings-tabs user-management-tabs" aria-label="User management sections">
      {sections.map((section) => <NavLink key={section.path} to={section.path} end>{section.label}</NavLink>)}
    </nav>
    <Outlet />
  </div>;
}

function SettingsLanding({ user }: { user: User }) {
  const firstSection = settingsSections.find(({ module }) => canAccessSettingsSection(user, module));
  return <Navigate to={firstSection?.path ?? "/access-denied"} replace />;
}

function ProductsLayout({ user }: { user: User }) {
  return (
    <div className="products-workspace">
      <nav className="staff-tabs products-tabs" aria-label="Products sections">
        {canManageProducts(user) && (
          <NavLink to="/products/add" end>Add Products</NavLink>
        )}
        <NavLink to="/products/list" end>Product List</NavLink>
      </nav>
      <Outlet />
    </div>
  );
}

function InventoryLayout({ user }: { user: User }) {
  const canManageInventory = user.roles.some((role) => ["admin", "manager", "inventory_manager"].includes(role));
  return <div className="products-workspace inventory-workspace">
    <nav className="staff-tabs products-tabs inventory-tabs" aria-label="Inventory sections">
      {inventoryNavigationItems.filter((section) => !("requiresManagement" in section) || canManageInventory)
        .map((section) => <NavLink key={section.route} to={section.route} end>{section.label}</NavLink>)}
    </nav>
    <Outlet />
  </div>;
}

function canManageProducts(user: User): boolean {
  return user.roles.some((role) => ["admin", "manager", "inventory_manager"].includes(role));
}

function PurchasingLayout({ user }: { user: User }) {
  return (
    <div className="purchasing-workspace">
      <nav className="staff-tabs products-tabs purchasing-tabs" aria-label="Purchasing sections">
        {purchasingNavigationItems.filter((section) => section.route !== "/purchases/manual-order"
          || canCreateManualPurchaseOrder(user)).map((section) => (
          <NavLink key={section.route} to={section.route} end>{section.label}</NavLink>
        ))}
      </nav>
      <Outlet />
    </div>
  );
}

function ShiftsLayout() {
  return (
    <div className="shifts-workspace">
      <nav className="staff-tabs products-tabs shifts-tabs" aria-label="Cashier shifts sections">
        {shiftNavigationItems.map((section) => (
          <NavLink key={section.route} to={section.route} end>{section.label}</NavLink>
        ))}
      </nav>
      <Outlet />
    </div>
  );
}

function BusinessPartnersLayout({ user }: { user: User }) {
  const canViewCustomers = user.modules?.includes("customers") === true;
  const canViewSuppliers = user.modules?.includes("suppliers") === true;
  if (!canViewCustomers && !canViewSuppliers) return <AccessDeniedPage />;
  return (
    <div className="business-partners-workspace">
      <nav className="staff-tabs business-partners-tabs" aria-label="Business partner sections">
        {canViewCustomers && <NavLink to="/business-partners/customers" end>Customers</NavLink>}
        {canViewSuppliers && <NavLink to="/business-partners/suppliers" end>Suppliers</NavLink>}
      </nav>
      <Outlet />
    </div>
  );
}

function BusinessPartnersLanding({ user }: { user: User }) {
  return <Navigate to={user.modules?.includes("customers")
    ? "/business-partners/customers"
    : "/business-partners/suppliers"} replace />;
}

function ChangePasswordPage() {
  const query = useQueryClient();
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const schema = z.object({
    currentPassword: z.string().min(1, "Enter your current password."),
    newPassword: z.string().min(4, "Use at least 4 characters.").max(200),
    confirmPassword: z.string().min(1, "Confirm your new password."),
  }).refine((values) => values.newPassword === values.confirmPassword, {
    path: ["confirmPassword"], message: "Passwords do not match.",
  });
  type Values = z.infer<typeof schema>;
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { currentPassword: "", newPassword: "", confirmPassword: "" },
  });
  const change = useMutation({
    mutationFn: async (values: Values) => api.post("/auth/change-password", {
      currentPassword: values.currentPassword, newPassword: values.newPassword,
    }),
    onSuccess: () => {
      const current = query.getQueryData<User>(["me"]);
      if (current) {
        const updated = { ...current, mustChangePassword: false };
        query.setQueryData(["me"], updated);
        navigate(getLandingPath(updated), { replace: true });
      } else {
        void query.invalidateQueries({ queryKey: ["me"] });
      }
    },
    onError: (reason) => setError(getErrorMessage(reason)),
  });
  return <main className="login-page"><section className="login-card">
    <div className="login-brand"><span className="brand-mark" aria-hidden="true">s</span><strong>Smart<span> POS</span></strong></div>
    <div className="login-form">
      <h1>Update your password</h1>
      <p className="form-description">Your administrator issued a temporary password. Create a new one to continue.</p>
      <form onSubmit={form.handleSubmit((values) => { setError(""); change.mutate(values); })}>
        <label className="field-label" htmlFor="current-password">Temporary password</label>
        <input id="current-password" type="password" autoComplete="current-password" {...form.register("currentPassword")} />
        {form.formState.errors.currentPassword && <small className="field-error">{form.formState.errors.currentPassword.message}</small>}
        <label className="field-label password-label" htmlFor="new-password">New password</label>
        <input id="new-password" type="password" autoComplete="new-password" {...form.register("newPassword")} />
        {form.formState.errors.newPassword && <small className="field-error">{form.formState.errors.newPassword.message}</small>}
        <label className="field-label password-label" htmlFor="confirm-password">Confirm new password</label>
        <input id="confirm-password" type="password" autoComplete="new-password" {...form.register("confirmPassword")} />
        {form.formState.errors.confirmPassword && <small className="field-error">{form.formState.errors.confirmPassword.message}</small>}
        {error && <div role="alert" className="error-banner">{error}</div>}
        <button className="button button-dark login-submit" disabled={change.isPending}>
          {change.isPending ? "Updating…" : "Update password"}
        </button>
      </form>
    </div>
  </section></main>;
}

function LoginPage({ onLogin }: { onLogin: (user: User) => void }) {
  const navigate = useNavigate();
  const [message, setMessage] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const schema = z.object({ identifier: z.string().trim().min(1, "Username or email is required."), password: z.string().min(1, "Password is required.") });
  type LoginValues = z.infer<typeof schema>;
  const form = useForm<LoginValues>({ resolver: zodResolver(schema), defaultValues: { identifier: "", password: "" } });
  const login = useMutation({
    mutationFn: async (values: LoginValues) => (await api.post<{ user: User }>("/auth/login", values)).data.user,
    onSuccess: (user) => {
      onLogin(user);
      navigate(user.mustChangePassword ? "/change-password" : getLandingPath(user));
    },
    onError: (error) => setMessage(getErrorMessage(error)),
  });
  return (
    <main className="login-page">
      <section className="login-card" aria-labelledby="login-title">
        <div className="login-brand">
          <span className="brand-mark" aria-hidden="true">s</span>
          <strong>Smart<span> POS</span></strong>
        </div>
        <div className="login-form">
          <h1 id="login-title">Sign in</h1>
          <p className="form-description">Enter your account details to continue.</p>
          <form onSubmit={form.handleSubmit((values) => { setMessage(""); login.mutate(values); })}>
            <label className="field-label" htmlFor="identifier">Username or email</label>
            <input id="identifier" type="text" autoComplete="username" autoFocus placeholder="Enter username or email" {...form.register("identifier")} />
            {form.formState.errors.identifier && <small className="field-error">{form.formState.errors.identifier.message}</small>}
            <label className="field-label password-label" htmlFor="password">Password</label>
            <div className="login-password-row">
              <input id="password" type={showPassword ? "text" : "password"} autoComplete="current-password" placeholder="Enter password" {...form.register("password")} />
              <button type="button" aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword} onClick={() => setShowPassword((visible) => !visible)}>{showPassword ? "Hide" : "Show"}</button>
            </div>
            {form.formState.errors.password && <small className="field-error">{form.formState.errors.password.message}</small>}
            {message && <div role="alert" className="error-banner">{message}</div>}
            <button className="button button-dark login-submit" disabled={login.isPending}>
              {login.isPending ? "Signing in…" : "Sign in"}
            </button>
          </form>
        </div>
        <footer className="login-footer">Smart POS · Retail management</footer>
      </section>
    </main>
  );
}

function AppShell({ user }: { user: User }) {
  const location = useLocation();
  const query = useQueryClient();
  const idleSettingsQuery = useQuery({
    queryKey: ["idle-screen-settings"],
    queryFn: async () => (await api.get<IdleScreenSettings>("/idle-screen/settings")).data,
  });
  const [idleScreenVisible, setIdleScreenVisible] = useState(false);
  const idleSettings = idleSettingsQuery.data ?? {
    companyName: "Smart POS",
    logoDataUrl: null,
    idleTimeoutSeconds: 300,
    background: "evergreen" as const,
  };
  const [isCompactViewport, setIsCompactViewport] = useState(() => window.matchMedia("(max-width: 790px)").matches);
  const [desktopSidebarMode, setDesktopSidebarMode] = useState<"closed" | "expanded" | "collapsed">("closed");
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const logout = useMutation({
    mutationFn: () => api.post("/auth/logout"),
    onSettled: () => { query.clear(); window.location.assign("/"); },
  });
  useEffect(() => {
    const mediaQuery = window.matchMedia("(max-width: 790px)");
    const updateViewport = () => {
      setIsCompactViewport(mediaQuery.matches);
      setDesktopSidebarMode("closed");
      setMobileSidebarOpen(false);
    };
    mediaQuery.addEventListener("change", updateViewport);
    return () => mediaQuery.removeEventListener("change", updateViewport);
  }, []);
  useEffect(() => {
    if (window.matchMedia("(max-width: 790px)").matches) setMobileSidebarOpen(false);
  }, [location.pathname]);
  useEffect(() => {
    let timeout = window.setTimeout(() => setIdleScreenVisible(true), idleSettings.idleTimeoutSeconds * 1000);
    const resetIdleTimer = (event: Event) => {
      if (idleScreenVisible) {
        event.preventDefault();
        event.stopPropagation();
        setIdleScreenVisible(false);
      }
      window.clearTimeout(timeout);
      timeout = window.setTimeout(() => setIdleScreenVisible(true), idleSettings.idleTimeoutSeconds * 1000);
    };
    const events: Array<keyof WindowEventMap> = ["pointerdown", "pointermove", "keydown", "wheel"];
    events.forEach((eventName) => window.addEventListener(eventName, resetIdleTimer, { capture: true, passive: false }));
    return () => {
      window.clearTimeout(timeout);
      events.forEach((eventName) => window.removeEventListener(eventName, resetIdleTimer, true));
    };
  }, [idleScreenVisible, idleSettings.idleTimeoutSeconds]);
  const isProducts = location.pathname.startsWith("/products");
  const isStickyModuleNav = isProducts
    || location.pathname.startsWith("/inventory/")
    || location.pathname.startsWith("/purchases")
    || location.pathname.startsWith("/reports")
    || location.pathname === "/settings"
    || location.pathname.startsWith("/settings/")
    || location.pathname.startsWith("/shifts/");
  const toggleSidebar = () => {
    if (isCompactViewport) setMobileSidebarOpen((open) => !open);
    else setDesktopSidebarMode((mode) => mode === "expanded" ? "closed" : "expanded");
  };
  const collapseSidebarAfterNavigation = () => {
    if (isCompactViewport) setMobileSidebarOpen(false);
    else setDesktopSidebarMode((mode) => mode === "expanded" ? "collapsed" : mode);
  };
  const sidebarStateClass = isCompactViewport
    ? mobileSidebarOpen ? " is-mobile-nav-open" : ""
    : desktopSidebarMode === "expanded" ? " is-sidebar-expanded"
      : desktopSidebarMode === "collapsed" ? " is-sidebar-collapsed" : "";
  const pageLabels: Record<string, string> = {
    "/inventory": "Inventory", "/business-partners": "Business Partners",
    "/business-partners/customers": "Business Partners", "/business-partners/suppliers": "Business Partners",
    "/suppliers": "Business Partners", "/purchases": "Purchasing",
    "/purchases/approvals": "Purchasing", "/purchases/notifications": "Purchasing",
    "/purchases/manual-order": "Purchasing", "/purchases/orders": "Purchasing",
    "/customers": "Business Partners", "/shifts": "Cashier shifts", "/expenses": "Expenses", "/sales": "Sales & returns",
    "/settings": "Settings", "/settings/notifications": "Settings", "/settings/user-management": "Settings",
    "/settings/user-management/users-access": "Settings", "/settings/user-management/role-default": "Settings",
    "/settings/user-management/create-user": "Settings", "/settings/user-management/staff-accounts": "Settings",
    "/settings/branches": "Settings",
    "/settings/price-history": "Settings", "/settings/backups": "Settings", "/settings/offline-sync": "Settings",
    "/settings/recycle-bin": "Settings", "/settings/idle-screen": "Settings",
    "/staff": "Settings", "/notifications": "Settings", "/price-history": "Settings", "/backups": "Settings",
    "/sync-monitor": "Settings", "/reports": "Reports", "/reports/daily": "Reports",
    "/reports/comparisons": "Reports", "/comparisons": "Reports", "/cashier-monitor": "Live cashiers",
    "/mpesa-payments": "M-Pesa Payments",
  };
  const pageLabel = pageLabels[location.pathname]
    ?? (location.pathname.startsWith("/inventory/") ? "Inventory"
      : location.pathname.startsWith("/shifts/") ? "Cashier shifts" : undefined);
  return (
    <>
    <NavigationLoadingOverlay locationKey={location.key} />
    <div
      className={`app-frame${sidebarStateClass}`}
      onClickCapture={(event) => {
        if (!(event.target instanceof Element)) return;
        const anchor = event.target.closest<HTMLAnchorElement>("a[href]");
        if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
        const destination = new URL(anchor.href, window.location.href);
        if (destination.origin !== window.location.origin
          || (destination.pathname === location.pathname && destination.search === location.search)) return;
        window.dispatchEvent(new Event("smartpos:navigation-start"));
      }}
    >
      <aside className="sidebar" id="workspace-sidebar">
        <Link to="/" className="brand"><span className="brand-mark">s</span><span>smart<strong>pos</strong></span></Link>
        <div className="branch-switcher"><div className="branch-avatar">M</div><div><strong>Main branch</strong><small>Retail workspace</small></div><ChevronDown size={15} /></div>
        <div className="nav-caption">WORKSPACE</div>
        <WorkspaceNavigation
          user={user}
          className="nav-list"
          linkClassName="nav-item"
          showShortcuts
          onNavigate={collapseSidebarAfterNavigation}
        />
        <div className="sidebar-bottom">
          <div className="help-card"><div className="help-icon"><Command size={17} /></div><strong>Need a hand?</strong><p>Your store tools, all in one place.</p></div>
          <button className="user-menu" onClick={() => logout.mutate()} title="Sign out">
            <div className="user-avatar">{user.name.slice(0, 1).toUpperCase()}</div>
            <div className="user-copy"><strong>{user.name}</strong><small>{user.roles[0] ?? "team member"}</small></div>
            <LogOut size={16} className="logout-icon" />
          </button>
        </div>
      </aside>
      <main className={`main-area${isStickyModuleNav ? " is-sticky-module-nav" : ""}`}>
        <header className="topbar">
          <button
            type="button"
            className="sidebar-toggle"
            aria-label={isCompactViewport
              ? mobileSidebarOpen ? "Close navigation" : "Open navigation"
              : desktopSidebarMode === "expanded" ? "Collapse sidebar" : "Expand sidebar"}
            aria-controls="workspace-sidebar"
            aria-expanded={isCompactViewport ? mobileSidebarOpen : desktopSidebarMode === "expanded"}
            onClick={toggleSidebar}
          >
            {(isCompactViewport ? mobileSidebarOpen : desktopSidebarMode === "expanded")
              ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
          </button>
          <WorkspaceNavigation
            user={user}
            className="global-workspace-nav"
            linkClassName="global-workspace-nav-link"
            topLevelOnly
            onNavigate={collapseSidebarAfterNavigation}
          />
          <div className="topbar-actions">
            <span className="global-workspace-title">{isProducts ? "Products" : pageLabel ?? "Overview"}</span>
            <div className="online-status"><span /> WORKSPACE CONNECTED</div>
            <button className="icon-button" onClick={() => logout.mutate()} aria-label="Sign out" title="Sign out"><LogOut size={16} /></button>
          </div>
        </header>
        {idleSettingsQuery.isError && <div role="alert" className="error-banner">Idle screen settings could not be loaded: {getErrorMessage(idleSettingsQuery.error)}</div>}
        <Outlet />
      </main>
    </div>
    {idleScreenVisible && <IdleScreen settings={idleSettings} onWake={() => setIdleScreenVisible(false)} />}
    </>
  );
}

export default App;