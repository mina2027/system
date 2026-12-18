import { create } from 'zustand';

const BRANCH_KEY = 'erp_selected_branch';

interface UiState {
  branchId: string;
  setBranchId: (branchId: string) => void;
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
}

export const useUi = create<UiState>((set) => ({
  branchId: typeof localStorage !== 'undefined' ? localStorage.getItem(BRANCH_KEY) ?? '' : '',
  setBranchId: (branchId) => {
    try {
      if (branchId) localStorage.setItem(BRANCH_KEY, branchId);
      else localStorage.removeItem(BRANCH_KEY);
    } catch {
      // تجاهل قيود التخزين المحلي
    }
    set({ branchId });
  },
  sidebarOpen: false,
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  toggleSidebar: () => set((state) => ({ sidebarOpen: !state.sidebarOpen })),
}));

/** بناء معاملات الاستعلام مع تمرير الفرع المحدد إن وجد */
export function branchQuery(extra: Record<string, string | number | undefined | null> = {}): Record<string, string | number | undefined | null> {
  const branchId = useUi.getState().branchId;
  return { ...extra, branchId: extra.branchId !== undefined ? extra.branchId : branchId || undefined };
}
