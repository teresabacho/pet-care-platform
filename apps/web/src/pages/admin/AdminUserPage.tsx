import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, Loader2 } from 'lucide-react'
import type { AdminUserDetailDto } from '@pet-care/shared'
import { Card } from '@/components/ui/card'
import { adminService } from '../../services/admin.service'
import { adminErrorMessage, userRoleText } from '@/lib/admin-labels'
import { TYPE_LABELS, formatDateTime } from '@/lib/device-labels'

function Row({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="flex justify-between gap-4 py-1.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right">{value}</span>
    </div>
  )
}

/** User card: role, created, counts and devices (masked numbers). Read-only. */
export default function AdminUserPage() {
  const { id = '' } = useParams()
  const [user, setUser] = useState<AdminUserDetailDto | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    adminService
      .user(id)
      .then(setUser)
      .catch((err) => setError(adminErrorMessage(err, 'Не вдалося завантажити користувача')))
  }, [id])

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <Link to="/admin/users" className="inline-flex items-center gap-1 text-sm text-muted-foreground">
        <ArrowLeft className="size-4" /> Користувачі
      </Link>
      {error && <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {!user && !error && <Loader2 className="size-6 animate-spin text-muted-foreground" />}
      {user && (
        <>
          <Card className="p-4">
            <h1 className="text-xl font-semibold">{user.email}</h1>
            <p className="mb-2 text-sm text-muted-foreground">
              {[user.firstName, user.lastName].filter(Boolean).join(' ') || 'ім’я не вказано'}
            </p>
            <div className="divide-y divide-zinc-100">
              <Row label="Роль" value={userRoleText(user)} />
              <Row label="Створено" value={formatDateTime(user.createdAt)} />
              {user.city && <Row label="Місто" value={user.city} />}
              <Row label="Тварини" value={user.petsCount} />
              <Row label="Замовлення як власник" value={user.bookingsAsOwner} />
              <Row label="Замовлення як доглядальник" value={user.bookingsAsCaretaker} />
              {user.invitePending && <Row label="Запрошення" value="ще не прийняте" />}
            </div>
          </Card>
          <Card className="p-4">
            <h2 className="mb-2 font-semibold">Пристрої ({user.devices.length})</h2>
            {user.devices.length === 0 ? (
              <p className="text-sm text-muted-foreground">Немає.</p>
            ) : (
              <ul className="divide-y divide-zinc-100 text-sm">
                {user.devices.map((d) => (
                  <li key={d.id} className="flex justify-between py-1.5">
                    <Link to={`/admin/devices/${d.id}`} className="underline-offset-2 hover:underline">
                      {d.name}
                    </Link>
                    <span className="text-muted-foreground">
                      {TYPE_LABELS[d.type]} · {d.externalIdMasked}
                      {!d.isActive && ' · вимкнено'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <p className="text-xs text-muted-foreground">Блокування й видалення користувачів з’являться пізніше.</p>
        </>
      )}
    </div>
  )
}
