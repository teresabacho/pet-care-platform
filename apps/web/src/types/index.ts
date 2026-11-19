import type {
  UserRole,
  ServiceType,
  PriceUnit,
  BookingStatus,
  DayType,
  Language,
  MediaOwnerType,
  MediaType,
  MediaBucket,
  MediaItemStatus,
  CaretakerSkill,
  AddonPriceUnit,
  CertificateType,
  DogSize,
  CatSize,
  PetAgeGroup,
  HomeCondition,
  AdditionalServiceCapability,
  RodentType,
  BirdType,
  OtherPetType,
  MessageType,
  PaymentStatus,
} from '@pet-care/shared'

export interface MediaItem {
  id: string
  ownerType: MediaOwnerType
  ownerId: string
  bucket: MediaBucket
  storageKey: string
  url: string
  thumbnailKey: string | null
  thumbnailUrl: string | null
  mediaType: MediaType
  mimeType: string
  sizeBytes: number
  width: number | null
  height: number | null
  durationSeconds: number | null
  status: MediaItemStatus
  orderIndex: number
  uploadedById: string
  createdAt: string
}

export interface User {
  id: string
  email: string
  role: UserRole
  firstName: string | null
  lastName: string | null
  phone: string | null
  avatarUrl: string | null
  country: string | null
  city: string | null
  street: string | null
  apartment: string | null
  floor: string | null
  entrance: string | null
  createdAt: string
  // /auth/me і /users/:id повертають з relation 'caretakerProfile'.
  caretakerProfile?: CaretakerProfile | null
}

export interface AuthTokens {
  access_token: string
  refresh_token: string
}

export interface CaretakerProfile {
  id: string
  userId: string
  bio: string | null
  experienceYears: number | null
  hourlyRate: string | null
  serviceTypes: ServiceType[]
  serviceLatitude: number | null
  serviceLongitude: number | null
  radiusKm: number | null
  skills: CaretakerSkill[]
  languages: Language[]
  availabilityUpdatedAt: string | null
  addressIsPublic: boolean
  isVerified: boolean
  avgRating: string | null
  reviewsCount: number
  country: string | null
  city: string | null
  street: string | null
  apartment: string | null
  floor: string | null
  entrance: string | null
}

// GET /users/:id for yourself.
export interface UserSelf extends User {
  caretakerProfile: CaretakerProfile | null
}

// Fields another person's profile may lack (OI-166): e-mail only for yourself and your booking
// partners; phone and the full address only for the other side of an accepted booking.
type PrivateUserField = 'email' | 'phone' | 'street' | 'apartment' | 'floor' | 'entrance'
type PrivateProfileField = 'street' | 'apartment' | 'floor' | 'entrance'

export type PublicCaretakerProfile = Omit<CaretakerProfile, PrivateProfileField> &
  Partial<Pick<CaretakerProfile, PrivateProfileField>>

// GET /users/:id: the full account for yourself, a reduced one for everybody else.
export type UserPublic = Omit<User, PrivateUserField | 'caretakerProfile'> &
  Partial<Pick<User, PrivateUserField>> & {
    caretakerProfile: PublicCaretakerProfile | null
  }

export interface Pet {
  id: string
  ownerId: string
  name: string
  species: string | null
  breed: string | null
  age: number | null
  ageMonths: number | null
  weight: string | null
  sex: string | null
  neutered: string | null
  dateAcquired: string | null
  description: string | null
  photoUrl: string | null
  specialNeeds: string | null
  details: PetDetails | null
  createdAt: string
}

export type BehaviorRating = 'good' | 'bad' | 'unknown' | 'depends'

export interface BehaviorAnswer {
  rating: BehaviorRating
  note?: string
}

export type ToiletFrequency = 'every_hour' | 'every_2h' | 'every_4h' | 'every_8h' | 'special'
export type EnergyLevel = 'high' | 'medium' | 'low'
export type FeedingKind = 'morning' | 'twice_daily' | 'special'
export type TimeAloneKind = '1h_or_less' | '1_to_4h' | '4_to_8h' | 'special'
export type MedicationKind = 'pills' | 'injections' | 'topical'

export interface Medication {
  kind: MedicationKind
  name: string
}

export interface PetDetails {
  behaviorWithKids?: BehaviorAnswer
  behaviorWithDogs?: BehaviorAnswer
  behaviorWithCats?: BehaviorAnswer
  toiletFrequency?: { kind: ToiletFrequency; note?: string }
  energyLevel?: EnergyLevel
  feedingSchedule?: { kind: FeedingKind; note?: string }
  timeAlone?: { kind: TimeAloneKind; note?: string }
  medications?: Medication[]
  careNotes?: string
}

export interface ServiceTier {
  id: string
  serviceOfferingId: string
  durationMinutes: number | null
  basePrice: string
  priceUnit: PriceUnit
  dayType: DayType
}

export interface SizeSurcharge {
  id: string
  serviceOfferingId: string
  petSpecies: 'DOG' | 'CAT'
  size: string
  surchargeAmount: string
}

export interface ServiceAddon {
  id: string
  serviceOfferingId: string
  name: string
  description: string | null
  price: string
  priceUnit: AddonPriceUnit
}

export interface ServiceInclusion {
  id: string
  serviceOfferingId: string
  text: string
  orderIndex: number
}

interface BasePolicyFields {
  id: string
  serviceOfferingId: string
  acceptedDogSizes: DogSize[]
  acceptedAgeGroups: PetAgeGroup[]
  acceptsSpecialNeedsPets: boolean
  capabilities: AdditionalServiceCapability[]
}

interface MultiSpeciesPolicyFields {
  acceptedCatSizes: CatSize[]
  acceptedRodentTypes: RodentType[]
  acceptedBirdTypes: BirdType[]
  acceptedOtherPetTypes: OtherPetType[]
}

export interface WalkingPolicy extends BasePolicyFields {
  acceptedCatSizes: CatSize[]
  maxDogsAtOnce: number
}

export interface PetSittingPolicy extends BasePolicyFields, MultiSpeciesPolicyFields {}

export interface BoardingPolicy extends BasePolicyFields, MultiSpeciesPolicyFields {
  homeConditions: HomeCondition[]
}

export interface GroomingPolicy extends BasePolicyFields, MultiSpeciesPolicyFields {}

export interface VetVisitPolicy extends BasePolicyFields, MultiSpeciesPolicyFields {}

export interface ServiceOffering {
  id: string
  caretakerId: string
  serviceType: ServiceType
  description: string | null
  experienceDescription: string | null
  experienceSkills: string[]
  createdAt: string
  // Enriched on /services and /services/:id responses (Phase 5.5)
  tiers?: ServiceTier[]
  sizeSurcharges?: SizeSurcharge[]
  addons?: ServiceAddon[]
  inclusions?: ServiceInclusion[]
  walkingPolicy?: WalkingPolicy | null
  petSittingPolicy?: PetSittingPolicy | null
  boardingPolicy?: BoardingPolicy | null
  groomingPolicy?: GroomingPolicy | null
  vetVisitPolicy?: VetVisitPolicy | null
  // @deprecated — фактично відсутні у відповіді бекенду після Phase 5.5,
  // але залишені для legacy-сторінок (ProfileEditPage, CaretakerCard,
  // SearchPage). На runtime повертають undefined; UI рендериться зламаним
  // у цих місцях, але це буде виправлено в 6.5.3 (заміна на tiers[]).
  price: string
  priceUnit: PriceUnit
  durationMinutes: number | null
}

// Search result: ServiceOffering with nested caretaker + user (from backend join)
export interface SearchResult extends ServiceOffering {
  caretaker: PublicCaretakerProfile & {
    user: UserPublic
  }
}

export interface Certificate {
  id: string
  caretakerProfileId: string
  type: CertificateType
  title: string
  mediaItemId: string
  mediaItem?: MediaItem
  uploadedAt: string
}

export interface Review {
  id: string
  authorId: string
  targetId: string
  bookingId: string
  rating: number
  comment: string | null
  createdAt: string
}

export interface Booking {
  id: string
  ownerId: string
  caretakerId: string
  petId: string
  serviceType: ServiceType
  status: BookingStatus
  scheduledStart: string
  scheduledEnd: string
  actualStart: string | null
  actualEnd: string | null
  price: string
  notes: string | null
  locationAddress?: string | null
  locationLatitude?: number | null
  locationLongitude?: number | null
  handoverConfirmedByOwner: boolean
  handoverConfirmedByCaretaker: boolean
  returnConfirmedByOwner: boolean
  returnConfirmedByCaretaker: boolean
  paymentStatus: PaymentStatus
  paymentExternalId: string | null
  paidAt: string | null
  cancellationReason: string | null
  cancelledByUserId: string | null
  cancelledAt: string | null
  createdAt: string
  // joined relations (present in detail responses)
  owner?: User
  caretaker?: User
  pet?: Pet
}

export interface CreateBookingDto {
  caretakerId: string
  petId: string
  serviceType: ServiceType
  tierId: string
  addonIds?: string[]
  scheduledStart: string
  scheduledEnd: string
  notes?: string
  /** Place of the service; required for every service except BOARDING. */
  address?: string
  latitude?: number
  longitude?: number
}

export interface ReviewsStats {
  reviews: Review[]
  averageRating: number | null
  totalCount: number
}

// ── Chat ────────────────────────────────────────────────────────────────────

export interface ChatMessageMedia {
  messageId: string
  mediaItemId: string
  orderIndex: number
  mediaItem?: MediaItem
}

export interface ChatMessage {
  id: string
  conversationId: string
  senderId: string
  messageType: MessageType
  text: string | null
  readAt: string | null
  createdAt: string
  mediaItems?: ChatMessageMedia[]
}

export interface ChatConversation {
  id: string
  otherParticipant: {
    id: string
    firstName: string | null
    lastName: string | null
    email: string
    avatarUrl: string | null
  }
  lastMessage: ChatMessage | null
  unreadCount: number
  lastMessageAt: string | null
  createdAt: string
}