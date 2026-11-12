import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Loader2, ShieldCheck } from 'lucide-react'
import type { StaffInviteInfoDto } from '@pet-care/shared'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { adminService } from '../../services/admin.service'
import { useAdminAuthStore } from '../../store/adminAuthStore'
import { ROLE_LABELS, adminErrorMessage } from '@/lib/admin-labels'
import { formatDateTime } from '@/lib/device-labels'

const MIN_PASSWORD = 6

/** /admin/invite/:token — the invited person sets their own password (link works once, 24 h). */
export default function AdminInvitePage() {
  const { token = '' } = useParams()
  const navigate = useNavigate()
  const login = useAdminAuthStore((s) => s.login)
  const logout = useAdminAuthStore((s) => s.logout)
  const [info, setInfo] = useState<StaffInviteInfoDto | null>(null)
  const [invalid, setInvalid] = useState(false)
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    adminService
      .inviteInfo(token)
      .then(setInfo)
      .catch(() => setInvalid(true))
  }, [token])

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (password !== repeat) {
      setError('Паролі не збігаються')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const tokens = await adminService.acceptInvite(token, password)
      logout()
      login(tokens)
      navigate('/admin/map', { replace: true })
    } catch (err) {
      setError(adminErrorMessage(err, 'Не вдалося встановити пароль'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-900 px-4">
      <Card className="w-full max-w-sm p-6">
        <div className="mb-4 flex items-center gap-2">
          <ShieldCheck className="size-6" />
          <h1 className="text-xl font-semibold">Запрошення в адмін-панель</h1>
        </div>
        {invalid ? (
          <div className="flex flex-col gap-3 text-sm">
            <p>Посилання недійсне, уже використане або застаріле (діє 24 години).</p>
            <p className="text-muted-foreground">Попросіть нове запрошення.</p>
            <Link to="/admin" className="text-blue-700 underline">
              До входу
            </Link>
          </div>
        ) : !info ? (
          <Loader2 className="size-6 animate-spin text-muted-foreground" />
        ) : (
          <form onSubmit={submit} className="flex flex-col gap-3">
            <p className="text-sm">
              <span className="font-medium">{info.email}</span> · {ROLE_LABELS[info.platformRole]}
            </p>
            <p className="text-xs text-muted-foreground">Посилання діє до {formatDateTime(info.expiresAt)} і лише один раз.</p>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="inv-pass">Новий пароль</Label>
              <Input
                id="inv-pass"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <span className="text-xs text-muted-foreground">Щонайменше {MIN_PASSWORD} символів</span>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="inv-repeat">Повторіть пароль</Label>
              <Input
                id="inv-repeat"
                type="password"
                autoComplete="new-password"
                value={repeat}
                onChange={(e) => setRepeat(e.target.value)}
              />
            </div>
            {error && <p className="text-sm text-red-700">{error}</p>}
            <Button type="submit" disabled={busy || password.length < MIN_PASSWORD || !repeat}>
              {busy && <Loader2 className="animate-spin" />}
              Зберегти пароль і увійти
            </Button>
          </form>
        )}
      </Card>
    </div>
  )
}
