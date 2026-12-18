import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { SelectOption } from '@erp/ui';
import { api } from '../api/client';
import { useAuth } from '../store/auth';

export interface Branch {
  id: string;
  code: string;
  name: string;
  address: string;
  phone: string;
  managerName: string;
  isActive: boolean;
  warehouse: { id: string; code: string; name: string } | null;
  createdAt: string;
}

/** قائمة الفروع المتاحة للمستخدم (تتطلب صلاحية branches.read) */
export function useBranches(enabled = true) {
  const hasPermission = useAuth((state) => state.hasPermission);
  const canRead = hasPermission('branches.read');
  const user = useAuth((state) => state.user);
  const query = useQuery({
    queryKey: ['branches-all'],
    queryFn: () => api.get<Branch[]>('/branches'),
    enabled: enabled && canRead,
    staleTime: 5 * 60 * 1000,
  });
  const branches = useMemo(() => {
    const all = query.data ?? [];
    if (!user) return all;
    if (user.branchIds.length > 0 && !user.roleCodes.includes('admin')) {
      return all.filter((branch) => user.branchIds.includes(branch.id));
    }
    return all;
  }, [query.data, user]);
  return { branches, isLoading: canRead && query.isLoading, canRead, refetch: query.refetch };
}

/** خيارات الفروع للقوائم المنسدلة */
export function useBranchOptions(): SelectOption[] {
  const { branches, canRead } = useBranches();
  const user = useAuth((state) => state.user);
  return useMemo(() => {
    if (canRead) {
      return branches
        .filter((branch) => branch.isActive || true)
        .map((branch) => ({ value: branch.id, label: `${branch.name} (${branch.code})` }));
    }
    return (user?.branchIds ?? []).map((id) => ({ value: id, label: 'الفرع المخصص' }));
  }, [branches, canRead, user]);
}
