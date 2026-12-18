import { create } from 'zustand';
import { api, ApiClientError, refreshAccessToken, setAccessToken } from '../api/client';

export interface AuthUser {
  id: string;
  username: string;
  fullName: string;
  email?: string;
  roleCodes: string[];
  permissions: string[];
  branchIds: string[];
  mustChangePassword: boolean;
  mfaEnabled: boolean;
}

export interface LoginResult {
  user: AuthUser;
  accessToken: string;
  expiresIn: number;
  csrfToken: string;
}

type AuthStatus = 'loading' | 'authenticated' | 'guest';

interface AuthState {
  user: AuthUser | null;
  status: AuthStatus;
  bootstrap: () => Promise<void>;
  login: (username: string, password: string, mfaCode?: string) => Promise<LoginResult>;
  logout: () => Promise<void>;
  reloadUser: () => Promise<void>;
  setUser: (user: AuthUser) => void;
  clearSession: () => void;
  hasPermission: (...permissions: string[]) => boolean;
  hasAnyPermission: (permissions: string[]) => boolean;
}

export const useAuth = create<AuthState>((set, get) => ({
  user: null,
  status: 'loading',

  bootstrap: async () => {
    try {
      if (get().status === 'authenticated' && get().user) return;
      const token = await refreshAccessToken();
      if (!token) {
        set({ user: null, status: 'guest' });
        return;
      }
      const data = await api.get<{ user: AuthUser }>('/auth/me', undefined, { skipAuthRefresh: true });
      set({ user: data.user, status: 'authenticated' });
    } catch {
      setAccessToken(null);
      set({ user: null, status: 'guest' });
    }
  },

  login: async (username, password, mfaCode) => {
    const body: Record<string, string> = { username, password };
    if (mfaCode) body.mfaCode = mfaCode;
    const result = await api.post<LoginResult>('/auth/login', body, { skipAuthRefresh: true });
    setAccessToken(result.accessToken);
    set({ user: result.user, status: 'authenticated' });
    return result;
  },

  logout: async () => {
    try {
      await api.post('/auth/logout', {}, { skipAuthRefresh: true });
    } catch {
      // نُنهي الجلسة محلياً حتى لو فشل الخادم
    }
    setAccessToken(null);
    set({ user: null, status: 'guest' });
  },

  reloadUser: async () => {
    const data = await api.get<{ user: AuthUser }>('/auth/me');
    set({ user: data.user, status: 'authenticated' });
  },

  setUser: (user) => set({ user, status: 'authenticated' }),

  clearSession: () => {
    setAccessToken(null);
    set({ user: null, status: 'guest' });
  },

  hasPermission: (...permissions) => {
    const user = get().user;
    if (!user) return false;
    return permissions.every(
      (permission) => user.permissions.includes(permission) || user.roleCodes.includes('admin'),
    );
  },

  hasAnyPermission: (permissions) => {
    const user = get().user;
    if (!user) return false;
    if (user.roleCodes.includes('admin')) return true;
    return permissions.some((permission) => user.permissions.includes(permission));
  },
}));

export function isMfaRequired(error: unknown): boolean {
  return error instanceof ApiClientError && error.code === 'MFA_REQUIRED';
}

export function isAccountLocked(error: unknown): boolean {
  return error instanceof ApiClientError && error.code === 'ACCOUNT_LOCKED';
}
