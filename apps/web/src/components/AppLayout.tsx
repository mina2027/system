import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  LayoutDashboard,
  ShoppingCart,
  Shirt,
  Tags,
  Boxes,
  Smartphone,
  Users,
  Truck,
  ClipboardList,
  Landmark,
  Wallet,
  UserCog,
  BarChart3,
  FolderArchive,
  MonitorSmartphone,
  ShieldCheck,
  Settings,
  ScrollText,
  LogOut,
  Menu,
  Building2,
  Download,
} from 'lucide-react';
import { Select, Spinner } from '@erp/ui';
import { ar } from '@erp/localization';
import { api } from '../api/client';
import { useAuth } from '../store/auth';
import { useUi } from '../store/ui';

interface BranchOption {
  id: string;
  code: string;
  name: string;
  isActive?: boolean;
}

interface NavItem {
  to: string;
  label: string;
  icon: ReactNode;
  permissions: string[];
  any?: boolean;
  end?: boolean;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: 'الرئيسية',
    items: [
      { to: '/', label: ar.nav.dashboard, icon: <LayoutDashboard size={18} />, permissions: ['dashboard.view'], end: true },
    ],
  },
  {
    label: 'العمليات',
    items: [
      { to: '/sales', label: ar.nav.sales, icon: <ShoppingCart size={18} />, permissions: ['sales.read'] },
      { to: '/products', label: ar.nav.products, icon: <Shirt size={18} />, permissions: ['catalog.read'] },
      { to: '/pricing', label: ar.nav.pricing, icon: <Tags size={18} />, permissions: ['pricing.read'] },
      { to: '/inventory', label: ar.nav.inventory, icon: <Boxes size={18} />, permissions: ['inventory.read'] },
      { to: '/allocations', label: ar.nav.allocations, icon: <Smartphone size={18} />, permissions: ['allocation.read'] },
      { to: '/customers', label: ar.nav.customers, icon: <Users size={18} />, permissions: ['customers.read'] },
      { to: '/procurement', label: ar.nav.purchases, icon: <ClipboardList size={18} />, permissions: ['procurement.read'] },
      { to: '/suppliers', label: ar.nav.suppliers, icon: <Truck size={18} />, permissions: ['suppliers.read'] },
    ],
  },
  {
    label: 'المالية والموارد',
    items: [
      { to: '/accounting', label: ar.nav.accounting, icon: <Landmark size={18} />, permissions: ['accounting.read'] },
      { to: '/shifts', label: ar.nav.cash, icon: <Wallet size={18} />, permissions: ['cash.read'] },
      { to: '/hr', label: ar.nav.employees, icon: <UserCog size={18} />, permissions: ['hr.read'] },
    ],
  },
  {
    label: 'المتابعة',
    items: [
      { to: '/reports', label: ar.nav.reports, icon: <BarChart3 size={18} />, permissions: ['reports.view'] },
      { to: '/devices', label: ar.nav.devices, icon: <MonitorSmartphone size={18} />, permissions: ['devices.read', 'sync.read'], any: true },
      { to: '/pos-download', label: 'تنزيل تطبيق نقطة البيع', icon: <Download size={18} />, permissions: ['devices.read'] },
    ],
  },
  {
    label: 'النظام',
    items: [
      { to: '/files', label: ar.nav.files, icon: <FolderArchive size={18} />, permissions: ['files.read'] },
      { to: '/users', label: ar.nav.users, icon: <ShieldCheck size={18} />, permissions: ['users.read', 'roles.read'], any: true },
      { to: '/settings', label: ar.nav.settings, icon: <Settings size={18} />, permissions: ['settings.read', 'branches.read'], any: true },
      { to: '/audit', label: ar.nav.audit, icon: <ScrollText size={18} />, permissions: ['audit.read'] },
    ],
  },
];

const ROLE_LABELS: Record<string, string> = {
  admin: 'مدير النظام',
  manager: 'مدير عام',
  accountant: 'محاسب',
  cashier: 'أمين صندوق',
  warehouse: 'أمين مخزن',
  auditor: 'مراجع',
};

export function AppLayout() {
  const user = useAuth((state) => state.user);
  const logout = useAuth((state) => state.logout);
  const hasPermission = useAuth((state) => state.hasPermission);
  const hasAnyPermission = useAuth((state) => state.hasAnyPermission);
  const branchId = useUi((state) => state.branchId);
  const setBranchId = useUi((state) => state.setBranchId);
  const sidebarOpen = useUi((state) => state.sidebarOpen);
  const setSidebarOpen = useUi((state) => state.setSidebarOpen);
  const location = useLocation();

  const canListBranches = hasPermission('branches.read');
  const branchesQuery = useQuery({
    queryKey: ['branches-for-select'],
    queryFn: () => api.get<BranchOption[]>('/branches'),
    enabled: canListBranches,
    staleTime: 5 * 60 * 1000,
  });

  // إن كان المستخدم مقيّداً بفرع واحد ولم يحدد فرعاً، يُحدَّد تلقائياً
  useEffect(() => {
    if (!branchId && user && user.branchIds.length === 1 && !user.roleCodes.includes('admin')) {
      setBranchId(user.branchIds[0]);
    }
  }, [branchId, user, setBranchId]);

  // التحقق من أن الفرع المحفوظ ما زال متاحاً للمستخدم
  useEffect(() => {
    if (!user || !branchId) return;
    if (user.branchIds.length > 0 && !user.branchIds.includes(branchId)) {
      setBranchId(user.branchIds[0] ?? '');
    }
  }, [user, branchId, setBranchId]);

  useEffect(() => {
    setSidebarOpen(false);
  }, [location.pathname, setSidebarOpen]);

  const branchOptions = useMemo(() => {
    const all = branchesQuery.data ?? [];
    const allowed = user && user.branchIds.length > 0 && !user.roleCodes.includes('admin')
      ? all.filter((branch) => user.branchIds.includes(branch.id))
      : all;
    return allowed
      .filter((branch) => branch.isActive !== false)
      .map((branch) => ({ value: branch.id, label: `${branch.name} (${branch.code})` }));
  }, [branchesQuery.data, user]);

  const roleLabel = user ? (ROLE_LABELS[user.roleCodes[0] ?? ''] ?? user.roleCodes.join('، ')) : '';
  const initials = (user?.fullName ?? '؟').trim().slice(0, 1);

  return (
    <div className="app-shell">
      {sidebarOpen ? <div className="app-mobile-overlay" onClick={() => setSidebarOpen(false)} /> : null}
      <aside className={`app-sidebar${sidebarOpen ? ' app-sidebar--open' : ''}`}>
        <div className="app-brand">
          <div className="app-brand__mark">ت</div>
          <div>
            <div className="app-brand__title">{ar.app.name}</div>
            <div className="app-brand__subtitle">{ar.app.tagline}</div>
          </div>
        </div>
        <nav className="app-nav" aria-label="القائمة الرئيسية">
          {NAV_GROUPS.map((group) => {
            const visible = group.items.filter((item) =>
              item.any ? hasAnyPermission(item.permissions) : hasPermission(...item.permissions),
            );
            if (visible.length === 0) return null;
            return (
              <div key={group.label}>
                <div className="app-nav__group-label">{group.label}</div>
                {visible.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) => `app-nav__link${isActive ? ' app-nav__link--active' : ''}`}
                  >
                    <span className="app-nav__icon">{item.icon}</span>
                    <span>{item.label}</span>
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>
        <div className="app-sidebar__footer">
          <span>الإصدار 1.0.0</span>
          <span>نظام عربي متكامل</span>
        </div>
      </aside>

      <div className="app-main">
        <header className="app-topbar">
          <div className="app-topbar__start">
            <button
              type="button"
              className="erp-icon-btn app-topbar__menu-btn"
              aria-label="فتح القائمة"
              onClick={() => setSidebarOpen(!sidebarOpen)}
            >
              <Menu size={20} />
            </button>
            {canListBranches ? (
              <div className="app-branch-select">
                <Select
                  aria-label="الفرع الحالي"
                  options={branchOptions}
                  placeholder={user && user.branchIds.length > 0 && !user.roleCodes.includes('admin') ? 'اختر الفرع' : 'كل الفروع'}
                  value={branchId}
                  onChange={(event) => setBranchId(event.target.value)}
                  disabled={branchesQuery.isLoading}
                />
              </div>
            ) : (
              <span className="erp-muted" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Building2 size={16} /> {branchId ? 'الفرع المحدد' : 'كل الفروع'}
              </span>
            )}
          </div>
          <div className="app-topbar__end">
            <div className="app-user-chip" title={user?.fullName}>
              <span className="app-user-chip__avatar">{initials}</span>
              <span>
                <span className="app-user-chip__name" style={{ display: 'block' }}>{user?.fullName}</span>
                <span className="app-user-chip__role" style={{ display: 'block' }}>{roleLabel}</span>
              </span>
            </div>
            <button
              type="button"
              className="erp-btn erp-btn--secondary erp-btn--sm"
              onClick={() => void logout()}
              title={ar.common.logout}
            >
              <LogOut size={15} />
              {ar.common.logout}
            </button>
          </div>
        </header>
        <main className="app-content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

export function FullPageLoader({ label = ar.common.loading }: { label?: string }) {
  return (
    <div className="center-box" style={{ minHeight: '100vh' }}>
      <Spinner size="lg" />
      <div>{label}</div>
    </div>
  );
}
