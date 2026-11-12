import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { StaffAccountDto } from '@pet-care/shared'
import type { AuthTokens } from '../types'

interface AdminAuthState {
  accessToken: string | null
  refreshToken: string | null
  account: StaffAccountDto | null
  login: (tokens: AuthTokens) => void
  setTokens: (tokens: AuthTokens) => void
  setAccount: (account: StaffAccountDto) => void
  logout: () => void
}

/**
 * Session of a platform staff account ([L]). Kept apart from the member session (authStore):
 * the admin panel and the owner / caretaker site never share tokens, even in one browser.
 */
export const useAdminAuthStore = create<AdminAuthState>()(
  persist(
    (set) => ({
      accessToken: null,
      refreshToken: null,
      account: null,
      login: (tokens) => set({ accessToken: tokens.access_token, refreshToken: tokens.refresh_token }),
      setTokens: (tokens) => set({ accessToken: tokens.access_token, refreshToken: tokens.refresh_token }),
      setAccount: (account) => set({ account }),
      logout: () => set({ accessToken: null, refreshToken: null, account: null }),
    }),
    { name: 'admin-auth-storage' },
  ),
)
