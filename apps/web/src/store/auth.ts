'use client'

import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { ROLE_LABELS, grantsForRole, roleFlags, type Grants, type OrgRole } from '@trinity/rbac'
import type { AuthMe, AuthTokens, Company, OrgSummary, Role, User } from '../types/auth'

const EMPTY_GRANTS: Grants = {}

interface AuthState {
  user: User | null
  roles: Role[]
  /** Vai trò trong tổ chức đang chọn (owner/admin/member). */
  role: OrgRole | null
  org: OrgSummary | null
  orgs: OrgSummary[]
  /** Quyền giao diện suy từ `role` — nguồn cho `usePermissions()`. */
  permissions: Grants
  isAdmin: boolean
  isOwner: boolean
  company: Company | null
  /** Phiên «chưa có công ty»: đăng nhập đúng nhưng không còn công ty hoạt động nào. */
  noOrg: boolean
  /** Tên công ty đang khoá tài khoản (chỉ có nghĩa khi `noOrg`). */
  lockedOrg: string | null
  accessToken: string | null
  refreshToken: string | null
  _hasHydrated: boolean
  setAuth: (auth: AuthMe, tokens: AuthTokens) => void
  clearAuth: () => void
  setHasHydrated: (value: boolean) => void
}

const AUTH_PERSIST_KEY = 'trinity-auth'

const authPersistStorage = createJSONStorage(() => ({
  getItem: (name: string): string | null => {
    try {
      return window.localStorage.getItem(name)
    } catch {
      return null
    }
  },
  setItem: (name: string, value: string): void => {
    try {
      window.localStorage.setItem(name, value)
    } catch {
      /* private mode / quota — state trong memory vẫn đúng */
    }
  },
  removeItem: (name: string): void => {
    try {
      window.localStorage.removeItem(name)
    } catch {
      /* ignore */
    }
  },
}))

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      roles: [],
      role: null,
      org: null,
      orgs: [],
      permissions: EMPTY_GRANTS,
      isAdmin: false,
      isOwner: false,
      company: null,
      noOrg: false,
      lockedOrg: null,
      accessToken: null,
      refreshToken: null,
      _hasHydrated: false,
      setAuth: (auth: AuthMe, tokens: AuthTokens) =>
        set((prev) => {
          if (auth.noOrg) {
            // Không có công ty: dọn sạch dấu vết công ty cũ (vai trò, quyền, tổ chức) để không giao diện nào tưởng còn quyền.
            return {
              company: null,
              user: auth.user,
              role: null,
              org: null,
              orgs: [],
              roles: [],
              permissions: EMPTY_GRANTS,
              isAdmin: false,
              isOwner: false,
              noOrg: true,
              lockedOrg: auth.lockedOrg ?? prev.lockedOrg,
              accessToken: tokens.accessToken,
              refreshToken: tokens.refreshToken,
            }
          }
          const role = auth.role ?? auth.org?.role ?? null
          const flags = role ? roleFlags(role) : null
          return {
            // Responses that omit `company` (older servers, partial refresh payloads) keep the known one.
            company: auth.company ?? prev.company,
            user: auth.user,
            role,
            org: auth.org ?? prev.org,
            orgs: auth.orgs ?? prev.orgs,
            roles:
              auth.roles ??
              (role ? [{ id: 0, name: auth.org?.role_name ?? ROLE_LABELS[role], is_system: true }] : prev.roles),
            permissions: role ? grantsForRole(role) : (auth.permissions ?? prev.permissions),
            isAdmin: flags?.is_admin ?? auth.isAdmin ?? prev.isAdmin,
            isOwner: flags?.is_owner ?? auth.isOwner ?? false,
            noOrg: false,
            lockedOrg: null,
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
          }
        }),
      clearAuth: () => {
        set({
          user: null,
          roles: [],
          role: null,
          org: null,
          orgs: [],
          permissions: EMPTY_GRANTS,
          isAdmin: false,
          isOwner: false,
          company: null,
          noOrg: false,
          lockedOrg: null,
          accessToken: null,
          refreshToken: null,
        })
        // Đảm bảo localStorage (persist) cũng bị xoá sạch để phiên cũ không
        // rehydrate lại trên tab khác / lần refresh kế tiếp.
        if (typeof window !== 'undefined') {
          try {
            useAuthStore.persist.clearStorage()
          } catch {
            window.localStorage.removeItem(AUTH_PERSIST_KEY)
          }
        }
      },
      setHasHydrated: (value: boolean) => set({ _hasHydrated: value }),
    }),
    {
      name: AUTH_PERSIST_KEY,
      storage: authPersistStorage,
      onRehydrateStorage: () => (state) => {
        state?.setHasHydrated(true)
      },
    },
  ),
)
