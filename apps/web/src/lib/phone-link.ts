import type { PhoneWalkStatusDto } from '@pet-care/shared'

/**
 * OI-195: whether `PhoneLinkStatus` would render anything. The caretaker always gets a status or a
 * setup hint; the owner only sees a phone or the silent-during-walk warning, so a caretaker without a
 * phone (and no warning yet) would leave the owner an empty card with just its title.
 */
export function hasPhoneLinkContent(status: PhoneWalkStatusDto, viewer: 'caretaker' | 'owner'): boolean {
  return viewer === 'caretaker' || status.phones.length > 0 || status.silentDuringWalk
}
