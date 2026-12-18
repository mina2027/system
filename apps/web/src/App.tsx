import { useEffect } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Navigate, Route, Routes } from 'react-router-dom';
import { setSessionListeners } from './api/client';
import { AppLayout } from './components/AppLayout';
import { GuestOnly, RequireAuth, RequirePermission } from './components/Guards';
import { useAuth } from './store/auth';
import { LoginPage } from './pages/LoginPage';
import { ChangePasswordPage } from './pages/ChangePasswordPage';
import { DashboardPage } from './pages/DashboardPage';
import { SalesPage } from './pages/SalesPage';
import { ProductsPage } from './pages/ProductsPage';
import { PricingPage } from './pages/PricingPage';
import { InventoryPage } from './pages/InventoryPage';
import { AllocationsPage } from './pages/AllocationsPage';
import { CustomersPage } from './pages/CustomersPage';
import { SuppliersPage } from './pages/SuppliersPage';
import { ProcurementPage } from './pages/ProcurementPage';
import { AccountingPage } from './pages/AccountingPage';
import { ShiftsPage } from './pages/ShiftsPage';
import { HrPage } from './pages/HrPage';
import { ReportsPage } from './pages/ReportsPage';
import { DevicesPage } from './pages/DevicesPage';
import { PosDownloadPage } from './pages/PosDownloadPage';
import { FilesPage } from './pages/FilesPage';
import { UsersPage } from './pages/UsersPage';
import { SettingsPage } from './pages/SettingsPage';
import { AuditPage } from './pages/AuditPage';
import { NotFoundPage } from './pages/NotFoundPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 15_000,
    },
  },
});

export default function App() {
  const bootstrap = useAuth((state) => state.bootstrap);
  const clearSession = useAuth((state) => state.clearSession);

  useEffect(() => {
    setSessionListeners({ onExpired: () => clearSession() });
    void bootstrap();
  }, [bootstrap, clearSession]);

  return (
    <QueryClientProvider client={queryClient}>
      <Routes>
        <Route
          path="/login"
          element={
            <GuestOnly>
              <LoginPage />
            </GuestOnly>
          }
        />
        <Route
          path="/change-password"
          element={
            <RequireAuth>
              <ChangePasswordPage />
            </RequireAuth>
          }
        />
        <Route
          element={
            <RequireAuth>
              <AppLayout />
            </RequireAuth>
          }
        >
          <Route
            index
            element={
              <RequirePermission permissions={['dashboard.view']}>
                <DashboardPage />
              </RequirePermission>
            }
          />
          <Route
            path="sales"
            element={
              <RequirePermission permissions={['sales.read']}>
                <SalesPage />
              </RequirePermission>
            }
          />
          <Route
            path="products"
            element={
              <RequirePermission permissions={['catalog.read']}>
                <ProductsPage />
              </RequirePermission>
            }
          />
          <Route
            path="pricing"
            element={
              <RequirePermission permissions={['pricing.read']}>
                <PricingPage />
              </RequirePermission>
            }
          />
          <Route
            path="inventory"
            element={
              <RequirePermission permissions={['inventory.read']}>
                <InventoryPage />
              </RequirePermission>
            }
          />
          <Route
            path="allocations"
            element={
              <RequirePermission permissions={['allocation.read']}>
                <AllocationsPage />
              </RequirePermission>
            }
          />
          <Route
            path="customers"
            element={
              <RequirePermission permissions={['customers.read']}>
                <CustomersPage />
              </RequirePermission>
            }
          />
          <Route
            path="procurement"
            element={
              <RequirePermission permissions={['procurement.read']}>
                <ProcurementPage />
              </RequirePermission>
            }
          />
          <Route
            path="suppliers"
            element={
              <RequirePermission permissions={['suppliers.read']}>
                <SuppliersPage />
              </RequirePermission>
            }
          />
          <Route
            path="accounting"
            element={
              <RequirePermission permissions={['accounting.read']}>
                <AccountingPage />
              </RequirePermission>
            }
          />
          <Route
            path="shifts"
            element={
              <RequirePermission permissions={['cash.read', 'sales.read']} any>
                <ShiftsPage />
              </RequirePermission>
            }
          />
          <Route
            path="hr"
            element={
              <RequirePermission permissions={['hr.read']}>
                <HrPage />
              </RequirePermission>
            }
          />
          <Route
            path="reports"
            element={
              <RequirePermission permissions={['reports.view']}>
                <ReportsPage />
              </RequirePermission>
            }
          />
          <Route
            path="devices"
            element={
              <RequirePermission permissions={['devices.read', 'sync.read']} any>
                <DevicesPage />
              </RequirePermission>
            }
          />
          <Route
            path="pos-download"
            element={
              <RequirePermission permissions={['devices.read']}>
                <PosDownloadPage />
              </RequirePermission>
            }
          />
          <Route
            path="files"
            element={
              <RequirePermission permissions={['files.read']}>
                <FilesPage />
              </RequirePermission>
            }
          />
          <Route
            path="users"
            element={
              <RequirePermission permissions={['users.read', 'roles.read']} any>
                <UsersPage />
              </RequirePermission>
            }
          />
          <Route
            path="settings"
            element={
              <RequirePermission permissions={['settings.read', 'branches.read']} any>
                <SettingsPage />
              </RequirePermission>
            }
          />
          <Route
            path="audit"
            element={
              <RequirePermission permissions={['audit.read']}>
                <AuditPage />
              </RequirePermission>
            }
          />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
        <Route path="/404" element={<NotFoundPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </QueryClientProvider>
  );
}
