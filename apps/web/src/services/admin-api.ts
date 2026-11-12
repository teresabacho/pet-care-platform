import axios from 'axios'
import type { AxiosError, InternalAxiosRequestConfig } from 'axios'
import { useAdminAuthStore } from '../store/adminAuthStore'
import { API_URL } from '../lib/api-config'
import type { AuthTokens } from '../types'

type RetryableRequest = InternalAxiosRequestConfig & { _retry?: boolean }

/** Axios instance of the admin panel: staff tokens only, refresh via /admin/auth/refresh. */
export const adminApi = axios.create({
  baseURL: API_URL,
  headers: { 'Content-Type': 'application/json' },
})

adminApi.interceptors.request.use((config) => {
  const token = useAdminAuthStore.getState().accessToken
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

function toLogin(): void {
  useAdminAuthStore.getState().logout()
  if (window.location.pathname !== '/admin') window.location.href = '/admin'
}

adminApi.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const original = error.config as RetryableRequest | undefined
    const isAuthCall = original?.url?.startsWith('/admin/auth/')
    if (error.response?.status === 401 && original && !original._retry && !isAuthCall) {
      original._retry = true
      const refreshToken = useAdminAuthStore.getState().refreshToken
      if (!refreshToken) {
        toLogin()
        return Promise.reject(error)
      }
      try {
        const { data } = await axios.post<AuthTokens>(`${API_URL}/admin/auth/refresh`, { refresh_token: refreshToken })
        useAdminAuthStore.getState().setTokens(data)
        original.headers.Authorization = `Bearer ${data.access_token}`
        return adminApi(original)
      } catch {
        toLogin()
      }
    }
    return Promise.reject(error)
  },
)
