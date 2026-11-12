import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Loader2, Search } from 'lucide-react'
import type { AdminUserListItemDto, Paged } from '@pet-care/shared'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { adminService } from '../../services/admin.service'
import { adminErrorMessage, userRoleText } from '@/lib/admin-labels'
import { formatDateTime } from '@/lib/device-labels'

/** Users: read-only list (block / delete come later). */
export default function AdminUsersPage() {
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<Paged<AdminUserListItemDto> | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    adminService
      .users(query, page)
      .then((d) => {
        setData(d)
        setError(null)
      })
      .catch((err) => setError(adminErrorMessage(err, 'Не вдалося завантажити користувачів')))
  }, [query, page])

  function submit(e: FormEvent) {
    e.preventDefault()
    setPage(1)
    setQuery(search.trim())
  }

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1

  return (
    <div className="flex max-w-5xl flex-col gap-4">
      <h1 className="text-2xl font-semibold">Користувачі</h1>
      <form onSubmit={submit} className="flex max-w-md gap-2">
        <Input placeholder="email або ім’я" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Пошук" />
        <Button type="submit" variant="outline">
          <Search /> Знайти
        </Button>
      </form>
      {error && <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {!data ? (
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full text-left text-sm">
            <thead className="border-b bg-zinc-50 text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Email</th>
                <th className="px-3 py-2 font-medium">Ім’я</th>
                <th className="px-3 py-2 font-medium">Роль</th>
                <th className="px-3 py-2 font-medium">Створено</th>
                <th className="px-3 py-2 font-medium">Пристрої</th>
                <th className="px-3 py-2 font-medium">Замовлення</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((u) => (
                <tr
                  key={u.id}
                  onClick={() => navigate(`/admin/users/${u.id}`)}
                  className="cursor-pointer border-b border-zinc-100 hover:bg-zinc-50"
                >
                  <td className="px-3 py-2">{u.email}</td>
                  <td className="px-3 py-2">{[u.firstName, u.lastName].filter(Boolean).join(' ') || '—'}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{userRoleText(u)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{formatDateTime(u.createdAt)}</td>
                  <td className="px-3 py-2">{u.devicesCount}</td>
                  <td className="px-3 py-2">{u.bookingsCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {data.items.length === 0 && <p className="p-4 text-sm text-muted-foreground">Нікого не знайдено.</p>}
        </Card>
      )}
      {data && data.total > data.pageSize && (
        <div className="flex items-center gap-2 text-sm">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Назад
          </Button>
          <span>
            Сторінка {page} з {pages} · усього {data.total}
          </span>
          <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Далі
          </Button>
        </div>
      )}
    </div>
  )
}
