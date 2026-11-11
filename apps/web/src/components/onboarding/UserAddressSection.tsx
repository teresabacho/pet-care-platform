import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { COUNTRY_LABELS, Country, SUPPORTED_COUNTRIES } from '@pet-care/shared'
import { geocodingService } from '@/services/geocoding.service'
import { useCaretakerOnboardingStore } from '../../store/caretakerOnboardingStore'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { cn } from '@/lib/utils'

// Адреса проживання користувача (User-level). Без карти — просто текстовий
// пошук через наш геокодер (проксі до Nominatim), який заповнює street/city/country. Карта (Step 3)
// потрібна лише для адреси послуг, де нам важлива точка для геопошуку.
export function UserAddressSection() {
  const { formData, setField } = useCaretakerOnboardingStore()
  const {
    userCountry,
    userAddressLabel,
    userStreet,
    userApartment,
    userFloor,
    userEntrance,
  } = formData

  const selectedCountry = SUPPORTED_COUNTRIES.includes(userCountry as Country)
    ? (userCountry as Country)
    : null

  const [query, setQuery] = useState(userAddressLabel)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [showDetails, setShowDetails] = useState(false)

  const handleSearch = async () => {
    if (!query.trim() || !selectedCountry) return
    setSearching(true)
    setSearchError(null)
    try {
      const data = await geocodingService.search(query.trim(), { countries: [selectedCountry] })
      if (data.length === 0) {
        setSearchError('Адресу не знайдено — спробуйте інше формулювання')
        return
      }
      const [first] = data
      setField('userAddressLabel', first.displayName)
      setQuery(first.displayName)
      if (first.street) setField('userStreet', first.street)
      const inferredCity = first.city ?? first.district
      if (inferredCity) setField('userCity', inferredCity)
      if (first.countryCode) setField('userCountry', first.countryCode)
    } catch {
      setSearchError('Не вдалося звʼязатись з геокодером')
    } finally {
      setSearching(false)
    }
  }

  const handleCountryChange = (next: Country) => {
    setField('userCountry', next)
    setField('userAddressLabel', '')
    setField('userStreet', '')
    setField('userCity', '')
    setQuery('')
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="userCountry">Країна проживання</Label>
        <Select
          value={selectedCountry ?? undefined}
          onValueChange={(v) => handleCountryChange(v as Country)}
        >
          <SelectTrigger id="userCountry">
            <SelectValue placeholder="Оберіть країну" />
          </SelectTrigger>
          <SelectContent>
            {SUPPORTED_COUNTRIES.map((c) => (
              <SelectItem key={c} value={c}>
                {COUNTRY_LABELS[c]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="userAddress">Адреса</Label>
        <div className="flex gap-2">
          <Input
            id="userAddress"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              selectedCountry
                ? 'Наприклад, Київ, вул. Хрещатик, 22'
                : 'Спершу оберіть країну'
            }
            disabled={!selectedCountry}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                handleSearch()
              }
            }}
          />
          <Button
            type="button"
            onClick={handleSearch}
            disabled={searching || !selectedCountry}
            variant="outline"
          >
            {searching ? 'Шукаю…' : 'Знайти'}
          </Button>
        </div>
        {searchError && <p className="text-sm text-destructive">{searchError}</p>}
        {userAddressLabel && !searchError && (
          <p className="text-xs text-zinc-500">{userAddressLabel}</p>
        )}
      </div>

      <div className="border border-zinc-200 rounded-lg">
        <button
          type="button"
          onClick={() => setShowDetails((v) => !v)}
          className="w-full px-4 py-3 flex items-center justify-between text-sm font-medium text-zinc-700 hover:bg-zinc-50"
        >
          <span>Уточнити адресу (опціонально)</span>
          <ChevronDown
            className={cn('w-4 h-4 transition-transform', showDetails && 'rotate-180')}
          />
        </button>
        {showDetails && (
          <div className="px-4 pb-4 pt-1 space-y-3 border-t border-zinc-200">
            <div className="space-y-1.5">
              <Label htmlFor="userStreet">Вулиця, будинок</Label>
              <Input
                id="userStreet"
                value={userStreet}
                onChange={(e) => setField('userStreet', e.target.value)}
                placeholder="вул. Хрещатик, 22"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1.5">
                <Label htmlFor="userApartment">Квартира</Label>
                <Input
                  id="userApartment"
                  value={userApartment}
                  onChange={(e) => setField('userApartment', e.target.value)}
                  placeholder="42"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="userFloor">Поверх</Label>
                <Input
                  id="userFloor"
                  value={userFloor}
                  onChange={(e) => setField('userFloor', e.target.value)}
                  placeholder="5"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="userEntrance">Підʼїзд</Label>
                <Input
                  id="userEntrance"
                  value={userEntrance}
                  onChange={(e) => setField('userEntrance', e.target.value)}
                  placeholder="2"
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
