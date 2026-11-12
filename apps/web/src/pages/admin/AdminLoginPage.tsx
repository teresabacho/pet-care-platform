import { useState, type FormEvent } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { Loader2, ShieldCheck } from 'lucide-react'
import axios from 'axios'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { adminService } from '../../services/admin.service'
import { useAdminAuthStore } from '../../store/adminAuthStore'

/** /admin — sign-in of platform staff only. Accounts are created by invite, there is no sign-up. */
export default function AdminLoginPage() {
  const accessToken = useAdminAuthStore((s) => s.accessToken)
  const login = useAdminAuthStore((s) => s.login)
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (accessToken) return <Navigate to="/admin/map" replace />

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      login(await adminService.login(email.trim(), password))
      navigate('/admin/map', { replace: true })
    } catch (err) {
      setError(
        axios.isAxiosError(err) && err.response?.status === 401
          ? 'Невірний email або пароль (вхід лише для адміністрації)'
          : 'Не вдалося увійти. Спробуйте ще раз.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-900 px-4">
      <Card className="w-full max-w-sm p-6">
        <div className="mb-4 flex items-center gap-2">
          <ShieldCheck className="size-6" />
          <h1 className="text-xl font-semibold">Адмін-панель</h1>
        </div>
        <form onSubmit={submit} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="admin-email">Email</Label>
            <Input id="admin-email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="admin-password">Пароль</Label>
            <Input
              id="admin-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          {error && <p className="text-sm text-red-700">{error}</p>}
          <Button type="submit" disabled={busy || !email || !password}>
            {busy && <Loader2 className="animate-spin" />}
            Увійти
          </Button>
          <p className="text-xs text-muted-foreground">
            Акаунт адміністрації створюється лише за посиланням-запрошенням.
          </p>
        </form>
      </Card>
    </div>
  )
}
