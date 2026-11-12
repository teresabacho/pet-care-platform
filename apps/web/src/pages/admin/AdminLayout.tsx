import { useEffect, useState } from 'react'
import { NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { Bell, Boxes, LogOut, Map, Menu, Radio, ShieldCheck, Users, X } from 'lucide-react'
import { PlatformRole } from '@pet-care/shared'
import { useAdminAuthStore } from '../../store/adminAuthStore'
import { adminService } from '../../services/admin.service'
import { ROLE_LABELS } from '@/lib/admin-labels'
import { cn } from '@/lib/utils'

const NAV = [
  { to: '/admin/map', label: 'Мої пристрої', icon: Map },
  { to: '/admin/others', label: 'Чужі пристрої', icon: Radio },
  { to: '/admin/events', label: 'Події', icon: Bell, badge: true },
  { to: '/admin/catalog', label: 'Трекери для видачі', icon: Boxes },
  { to: '/admin/users', label: 'Користувачі', icon: Users, adminOnly: true },
]

/**
 * Admin panel shell ([L]): its own menu, no owner / caretaker header. Only a staff session
 * gets here; anyone else is sent to the /admin sign-in page.
 */
export default function AdminLayout() {
  const accessToken = useAdminAuthStore((s) => s.accessToken)
  const account = useAdminAuthStore((s) => s.account)
  const setAccount = useAdminAuthStore((s) => s.setAccount)
  const logout = useAdminAuthStore((s) => s.logout)
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [unread, setUnread] = useState(0)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!accessToken) return
    adminService.me().then(setAccount).catch(() => undefined)
  }, [accessToken, setAccount])

  useEffect(() => {
    if (!accessToken) return
    let alive = true
    const load = () =>
      adminService
        .unreadCount()
        .then((n) => alive && setUnread(n))
        .catch(() => undefined)
    load()
    const t = setInterval(load, 30_000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [accessToken, pathname])

  if (!accessToken) return <Navigate to="/admin" replace />

  const isAdmin = account?.platformRole === PlatformRole.ADMIN
  const items = NAV.filter((n) => !n.adminOnly || isAdmin)

  function signOut() {
    logout()
    navigate('/admin', { replace: true })
  }

  const menu = (
    <nav className="flex flex-col gap-1">
      {items.map(({ to, label, icon: Icon, badge }) => (
        <NavLink
          key={to}
          to={to}
          onClick={() => setOpen(false)}
          className={({ isActive }) =>
            cn(
              'flex items-center gap-2 rounded-md px-3 py-2 text-sm',
              isActive ? 'bg-zinc-800 text-white' : 'text-zinc-300 hover:bg-zinc-800/60 hover:text-white',
            )
          }
        >
          <Icon className="size-4" />
          <span className="flex-1">{label}</span>
          {badge && unread > 0 && (
            <span className="rounded-full bg-red-500 px-1.5 text-xs font-semibold text-white" aria-label="непрочитані події">
              {unread}
            </span>
          )}
        </NavLink>
      ))}
    </nav>
  )

  const footer = (
    <div className="mt-auto flex flex-col gap-2 border-t border-zinc-800 pt-3 text-xs text-zinc-400">
      {account && (
        <div>
          <div className="truncate text-zinc-200">{account.email}</div>
          <div>{ROLE_LABELS[account.platformRole]}</div>
        </div>
      )}
      <button onClick={signOut} className="inline-flex items-center gap-2 text-left text-zinc-300 hover:text-white">
        <LogOut className="size-4" /> Вийти
      </button>
    </div>
  )

  return (
    <div className="min-h-screen bg-zinc-50 md:flex">
      <aside className="hidden w-60 shrink-0 flex-col gap-4 bg-zinc-900 p-4 md:flex md:min-h-screen md:sticky md:top-0 md:h-screen">
        <div className="flex items-center gap-2 font-semibold text-white">
          <ShieldCheck className="size-5" /> PawMate · адмін
        </div>
        {menu}
        {footer}
      </aside>

      <header className="flex items-center justify-between bg-zinc-900 px-4 py-3 text-white md:hidden">
        <div className="flex items-center gap-2 font-semibold">
          <ShieldCheck className="size-5" /> PawMate · адмін
          {unread > 0 && <span className="rounded-full bg-red-500 px-1.5 text-xs">{unread}</span>}
        </div>
        <button onClick={() => setOpen((v) => !v)} aria-label="Меню">
          {open ? <X className="size-5" /> : <Menu className="size-5" />}
        </button>
      </header>
      {open && (
        <div className="flex flex-col gap-3 bg-zinc-900 p-4 md:hidden">
          {menu}
          {footer}
        </div>
      )}

      <main className="min-w-0 flex-1 px-4 py-6 md:px-8">
        <Outlet />
      </main>
    </div>
  )
}
