import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { EmptyState, PageHeader } from '@erp/ui';
import { useAuth } from '../store/auth';
import { FullPageLoader } from './AppLayout';

export function RequireAuth({ children }: { children: ReactNode }) {
  const status = useAuth((state) => state.status);
  const user = useAuth((state) => state.user);
  const location = useLocation();

  if (status === 'loading') return <FullPageLoader />;
  if (status === 'guest' || !user) {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }
  if (user.mustChangePassword && location.pathname !== '/change-password') {
    return <Navigate to="/change-password" replace />;
  }
  return <>{children}</>;
}

export function GuestOnly({ children }: { children: ReactNode }) {
  const status = useAuth((state) => state.status);
  const user = useAuth((state) => state.user);
  if (status === 'loading') return <FullPageLoader />;
  if (status === 'authenticated' && user) {
    return <Navigate to={user.mustChangePassword ? '/change-password' : '/'} replace />;
  }
  return <>{children}</>;
}

export function RequirePermission({
  permissions,
  any = false,
  children,
}: {
  permissions: string[];
  any?: boolean;
  children: ReactNode;
}) {
  const user = useAuth((state) => state.user);
  const granted = user
    ? any
      ? user.roleCodes.includes('admin') || permissions.some((p) => user.permissions.includes(p))
      : permissions.every((p) => user.permissions.includes(p) || user.roleCodes.includes('admin'))
    : false;

  if (!granted) {
    return (
      <div className="page-stack">
        <PageHeader title="غير مصرّح بالوصول" />
        <EmptyState
          title="لا تملك صلاحية عرض هذه الصفحة"
          description="تواصل مع مدير النظام لمنحك الصلاحية المطلوبة."
        />
      </div>
    );
  }
  return <>{children}</>;
}
