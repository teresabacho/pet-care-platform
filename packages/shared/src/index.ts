export enum UserRole {
    OWNER = 'OWNER',
    CARETAKER = 'CARETAKER',
}

// Platform staff role ([L]). A staff account is a separate kind of account: users.role is NULL
// (never OWNER / CARETAKER, no pets, bookings or services). Created only by an invite from the
// admin CLI (`pnpm admin invite`), signs in only on /admin. ADMIN — admin panel, own research
// devices like in Traccar, device catalog, custom tracker commands; SUPPORT — technical device
// status. Neither sees coordinates of other people's devices without an active owner grant.
export enum PlatformRole {
    ADMIN = 'ADMIN',
    SUPPORT = 'SUPPORT',
}

export enum ServiceType {
    WALKING = 'WALKING',
    PET_SITTING = 'PET_SITTING',
    BOARDING = 'BOARDING',
    GROOMING = 'GROOMING',
    VET_VISIT = 'VET_VISIT',
}

// Одиниця тарифікації послуги
// PER_SESSION — фіксована ціна за сеанс (наприклад, вигул 1 год = 150 грн)
// PER_HOUR    — погодинна ставка
// PER_DAY     — добова ставка (перетримка, пет-сіттінг)
export enum BookingStatus {
    PENDING           = 'PENDING',
    CONFIRMED         = 'CONFIRMED',
    HANDOVER_PENDING  = 'HANDOVER_PENDING',
    IN_PROGRESS       = 'IN_PROGRESS',
    RETURN_PENDING    = 'RETURN_PENDING',
    COMPLETED         = 'COMPLETED',
    CANCELLED         = 'CANCELLED',
}

export enum PriceUnit {
    PER_SESSION = 'PER_SESSION',
    PER_HOUR = 'PER_HOUR',
    PER_DAY = 'PER_DAY',
}

// Тип дня для тарифу. REGULAR — будні. WEEKEND — субота/неділя.
// HOLIDAY — державні свята (поки caretaker сам декларує наявність такого
// тарифу; календар свят підключиться окремо). Booking при створенні
// підбирає найбільш специфічний tier тієї ж тривалості залежно від
// дати: HOLIDAY > WEEKEND > REGULAR (з fallback на REGULAR).
export enum DayType {
    REGULAR = 'REGULAR',
    WEEKEND = 'WEEKEND',
    HOLIDAY = 'HOLIDAY',
}

// Мови, якими caretaker може спілкуватися з клієнтом. Коди ISO 639-1.
// Список свідомо обмежений — можна розширити, коли реальні користувачі
// почнуть запитувати інші.
export enum Language {
    UK = 'UK',
    EN = 'EN',
    PL = 'PL',
    DE = 'DE',
    FR = 'FR',
    ES = 'ES',
}

export const LANGUAGE_LABELS: Record<Language, string> = {
    [Language.UK]: 'Українська',
    [Language.EN]: 'English',
    [Language.PL]: 'Polski',
    [Language.DE]: 'Deutsch',
    [Language.FR]: 'Français',
    [Language.ES]: 'Español',
};

// Слоти доступності caretaker-а: ранкова робота, обідня, після обіду, вечірня.
// Один день = чотири слоти, кожен зі статусом available/blocked.
export enum AvailabilitySlot {
    MORNING = 'MORNING', // 7–11
    MIDDAY = 'MIDDAY', // 11–15
    AFTERNOON = 'AFTERNOON', // 15–18
    EVENING = 'EVENING', // 18–23
}

export const AVAILABILITY_SLOT_LABELS: Record<AvailabilitySlot, string> = {
    [AvailabilitySlot.MORNING]: '7–11',
    [AvailabilitySlot.MIDDAY]: '11–15',
    [AvailabilitySlot.AFTERNOON]: '15–18',
    [AvailabilitySlot.EVENING]: '18–23',
};

// Усі слоти у відображуваному порядку (для рендеру grid).
export const AVAILABILITY_SLOTS_ORDER: AvailabilitySlot[] = [
    AvailabilitySlot.MORNING,
    AvailabilitySlot.MIDDAY,
    AvailabilitySlot.AFTERNOON,
    AvailabilitySlot.EVENING,
];

export enum TrackingSessionStatus {
    ACTIVE = 'ACTIVE',
    COMPLETED = 'COMPLETED',
    CANCELLED = 'CANCELLED',
}

export enum WalkSegmentStatus {
    ACTIVE = 'ACTIVE',
    COMPLETED = 'COMPLETED',
}

// Where a TrackPoint came from. A walk may have several sources at once (pet's tracker and
// caretaker's phone); each is stored and drawn as its own line.
// BROWSER = `tracking:send-point` over WebSocket (GPS emulator CLI, in-app emulator).
export enum TrackPointSource {
    TRACKER = 'TRACKER',
    PHONE = 'PHONE',
    BROWSER = 'BROWSER',
}

// Order in which a source becomes the walk's "main" one (distance, stats, route).
export const TRACK_SOURCE_PRIORITY: readonly TrackPointSource[] = [
    TrackPointSource.TRACKER,
    TrackPointSource.PHONE,
    TrackPointSource.BROWSER,
];

// A line needs two points to have a length.
export const MIN_POINTS_FOR_MAIN_SOURCE = 2;

/**
 * Main source of a walk: the tracker if it has a line (it is on the pet), else the
 * caretaker's phone, else the browser/emulator. If no source has two points, the first one
 * that has any point. null = no points at all. Used by the API (distance) and the web page.
 */
export function pickMainSource(
    pointCounts: Partial<Record<TrackPointSource, number>>,
): TrackPointSource | null {
    const withLine = TRACK_SOURCE_PRIORITY.find((s) => (pointCounts[s] ?? 0) >= MIN_POINTS_FOR_MAIN_SOURCE);
    if (withLine) return withLine;
    return TRACK_SOURCE_PRIORITY.find((s) => (pointCounts[s] ?? 0) > 0) ?? null;
}

// Типи повідомлень у чаті. TEXT — звичайне текстове повідомлення.
// MEDIA — повідомлення з вкладеннями (зображення/відео/документи), text є caption-ом (опціонально).
export enum MessageType {
    TEXT  = 'TEXT',
    MEDIA = 'MEDIA',
}

// Стан оплати замовлення. Незалежна вісь від BookingStatus — замовлення
// може бути CONFIRMED але ще AWAITING_PAYMENT, чи навпаки PAID але ще PENDING.
export enum PaymentStatus {
    AWAITING_PAYMENT = 'AWAITING_PAYMENT',
    PAID             = 'PAID',
    FAILED           = 'FAILED',
    REFUNDED         = 'REFUNDED',
}

// Тип сутності, до якої прив'язаний MediaItem.
// ownerId інтерпретується відповідно до цього enum (поліморфне посилання
// без foreign key — цілісність гарантується на рівні сервісу).
export enum MediaOwnerType {
    USER_AVATAR = 'USER_AVATAR',
    PET_AVATAR = 'PET_AVATAR',
    CARETAKER_GALLERY = 'CARETAKER_GALLERY',
    PET_GALLERY = 'PET_GALLERY',
    REVIEW_PHOTO = 'REVIEW_PHOTO',
    MESSAGE_MEDIA = 'MESSAGE_MEDIA',
    CARETAKER_CERTIFICATE = 'CARETAKER_CERTIFICATE',
}

// Стани життєвого циклу MediaItem.
// PENDING — рядок створено, файл ще не підтверджений (presigned upload flow).
// READY — файл у сховищі і прив'язаний до сутності.
// DELETED — soft delete; cron видалить файл з S3 повністю.
// EXPIRED — PENDING, який не був confirmed протягом TTL; файл, якщо є, прибирається.
export enum MediaItemStatus {
    PENDING = 'PENDING',
    READY = 'READY',
    DELETED = 'DELETED',
    EXPIRED = 'EXPIRED',
}

export enum MediaType {
    IMAGE = 'IMAGE',
    VIDEO = 'VIDEO',
    DOCUMENT = 'DOCUMENT',
}

export enum MediaBucket {
    PUBLIC = 'PUBLIC',
    PRIVATE = 'PRIVATE',
}

// ISO 3166-1 alpha-2 коди країн, де платформа працює.
// Щоб додати нову країну: дописати enum, COUNTRY_LABELS, COUNTRY_NOMINATIM_CODES,
// та (опціонально) TOP_CITIES — далі вона автоматично підтягнеться у пошуку,
// AddressPicker і будь-де, що читає SUPPORTED_COUNTRIES.
export enum Country {
    UA = 'UA',
    PL = 'PL',
    HU = 'HU',
}

export const COUNTRY_LABELS: Record<Country, string> = {
    [Country.UA]: 'Україна',
    [Country.PL]: 'Польща',
    [Country.HU]: 'Угорщина',
};

// ISO 3166-1 alpha-2 коди в нижньому регістрі — формат, який очікує Nominatim
// у параметрі ?countrycodes=...
export const COUNTRY_NOMINATIM_CODES: Record<Country, string> = {
    [Country.UA]: 'ua',
    [Country.PL]: 'pl',
    [Country.HU]: 'hu',
};

export const SUPPORTED_COUNTRIES: Country[] = Object.values(Country);

export interface TopCity {
    nameUk: string;
    country: Country;
    lat: number;
    lng: number;
}

// Список міст, які показуються як підказки до того, як користувач почав вводити.
// Базується на топ-3-5 містах кожної підтримуваної країни. Координати — з OpenStreetMap.
// Згодом цей список можна замінити на динамічний на основі реального розподілу замовлень.
export const TOP_CITIES: TopCity[] = [
    { nameUk: 'Київ', country: Country.UA, lat: 50.4501, lng: 30.5234 },
    { nameUk: 'Львів', country: Country.UA, lat: 49.8397, lng: 24.0297 },
    { nameUk: 'Харків', country: Country.UA, lat: 49.9935, lng: 36.2304 },
    { nameUk: 'Одеса', country: Country.UA, lat: 46.4825, lng: 30.7233 },
    { nameUk: 'Дніпро', country: Country.UA, lat: 48.4647, lng: 35.0462 },
    { nameUk: 'Варшава', country: Country.PL, lat: 52.2297, lng: 21.0122 },
    { nameUk: 'Краків', country: Country.PL, lat: 50.0647, lng: 19.945 },
    { nameUk: 'Вроцлав', country: Country.PL, lat: 51.1079, lng: 17.0385 },
    { nameUk: 'Будапешт', country: Country.HU, lat: 47.4979, lng: 19.0402 },
    { nameUk: 'Дебрецен', country: Country.HU, lat: 47.5316, lng: 21.6273 },
];

// Навички доглядальника. Прив'язані до особи (CaretakerProfile), а не до конкретної послуги —
// одна людина має ті самі сертифікати/вміння для всіх своїх послуг.
export enum CaretakerSkill {
    INJECTIONS          = 'INJECTIONS',
    FIRST_AID           = 'FIRST_AID',
    PHOTO_VIDEO_REPORTS = 'PHOTO_VIDEO_REPORTS',
    SPECIAL_NEEDS       = 'SPECIAL_NEEDS',
    FEEDING_SCHEDULE    = 'FEEDING_SCHEDULE',
    DOG_TRAINER         = 'DOG_TRAINER',
    POST_SURGERY_CARE   = 'POST_SURGERY_CARE',
}

// Розмір собаки. MEDIUM — базова категорія, для якої встановлюється `ServiceTier.basePrice`.
// Інші розміри використовують `SizeSurcharge.surchargeAmount` (може бути від'ємним).
export enum DogSize {
    MINI        = 'MINI',          // до 4 кг
    SMALL       = 'SMALL',         // 4–10 кг
    MEDIUM      = 'MEDIUM',        // 10–25 кг — БАЗОВИЙ
    LARGE       = 'LARGE',         // 25–40 кг
    EXTRA_LARGE = 'EXTRA_LARGE',   // 40+ кг
}

// Розмір кота. MEDIUM — базова категорія для `ServiceTier.basePrice`.
export enum CatSize {
    SMALL  = 'SMALL',   // до 3.5 кг
    MEDIUM = 'MEDIUM',  // 3.5–6.5 кг — БАЗОВИЙ
    LARGE  = 'LARGE',   // 6.5+ кг
}

export enum PetAgeGroup {
    PUPPY_OR_KITTEN = 'PUPPY_OR_KITTEN',
    YOUNG           = 'YOUNG',
    ADULT           = 'ADULT',
    SENIOR          = 'SENIOR',
    ELDERLY         = 'ELDERLY',
}

// Дрібні гризуни/кролики — підходять для PET_SITTING, BOARDING, GROOMING, VET_VISIT.
export enum RodentType {
    HAMSTER     = 'HAMSTER',
    GUINEA_PIG  = 'GUINEA_PIG',
    RAT         = 'RAT',
    MOUSE       = 'MOUSE',
    RABBIT      = 'RABBIT',
    FERRET      = 'FERRET',
    CHINCHILLA  = 'CHINCHILLA',
}

// Птахи. Підходять для PET_SITTING, VET_VISIT і частково BOARDING.
export enum BirdType {
    PARROT       = 'PARROT',
    BUDGERIGAR   = 'BUDGERIGAR',
    COCKATIEL    = 'COCKATIEL',
    CANARY       = 'CANARY',
    FINCH        = 'FINCH',
    OTHER_BIRD   = 'OTHER_BIRD',
}

// Інші екзотичні тварини. Підходять переважно для PET_SITTING та VET_VISIT.
export enum OtherPetType {
    TURTLE  = 'TURTLE',
    FISH    = 'FISH',
    SNAKE   = 'SNAKE',
    LIZARD  = 'LIZARD',
    OTHER   = 'OTHER',
}

// Умови дому для BoardingPolicy. Структуровані як opt-in взаємовиключні пари —
// доглядальник може не вказувати ознаку взагалі, але якщо вказав «без двору»,
// то «з двором» уже не може. Сервер валідує конфлікти за HOME_CONDITION_CONFLICTS.
export enum HomeCondition {
    APARTMENT                   = 'APARTMENT',
    HOUSE                       = 'HOUSE',
    HAS_BALCONY                 = 'HAS_BALCONY',
    NO_BALCONY                  = 'NO_BALCONY',
    HAS_YARD                    = 'HAS_YARD',
    NO_YARD                     = 'NO_YARD',
    HAS_SEPARATE_PET_AREA       = 'HAS_SEPARATE_PET_AREA',
    NO_SEPARATE_PET_AREA        = 'NO_SEPARATE_PET_AREA',
    PETS_ON_FURNITURE_ALLOWED   = 'PETS_ON_FURNITURE_ALLOWED',
    PETS_ON_FURNITURE_FORBIDDEN = 'PETS_ON_FURNITURE_FORBIDDEN',
    PETS_ON_BED_ALLOWED         = 'PETS_ON_BED_ALLOWED',
    PETS_ON_BED_FORBIDDEN       = 'PETS_ON_BED_FORBIDDEN',
    SMOKE_FREE                  = 'SMOKE_FREE',
    HAS_SMOKERS                 = 'HAS_SMOKERS',
    NO_KIDS                     = 'NO_KIDS',
    HAS_KIDS                    = 'HAS_KIDS',
    NO_OTHER_PETS               = 'NO_OTHER_PETS',
    HAS_OTHER_PETS              = 'HAS_OTHER_PETS',
}

// Додаткові спроможності, спільні для політик пет-сіттінгу/боардингу/прогулянок.
export enum AdditionalServiceCapability {
    HAS_OWN_TRANSPORT = 'HAS_OWN_TRANSPORT',
    PICKUP_DELIVERY   = 'PICKUP_DELIVERY',
    VET_TRANSPORT     = 'VET_TRANSPORT',
    GROOMING_BASIC    = 'GROOMING_BASIC',
}

// Одиниця тарифікації для ServiceAddon. Множник застосовується при створенні Booking:
// PER_BOOKING — ×1, PER_DAY — ×days, PER_WALK — ×walks.
export enum AddonPriceUnit {
    PER_BOOKING = 'PER_BOOKING',
    PER_DAY     = 'PER_DAY',
    PER_WALK    = 'PER_WALK',
}

export enum CertificateType {
    VET_DEGREE        = 'VET_DEGREE',
    TRAINER_COURSE    = 'TRAINER_COURSE',
    FIRST_AID_COURSE  = 'FIRST_AID_COURSE',
    GROOMING_COURSE   = 'GROOMING_COURSE',
    SCHOOL_DIPLOMA    = 'SCHOOL_DIPLOMA',
    COLLEGE_DIPLOMA   = 'COLLEGE_DIPLOMA',
    UNIVERSITY_DEGREE = 'UNIVERSITY_DEGREE',
    OTHER             = 'OTHER',
}

// Пари HomeCondition, які не можуть бути активні одночасно для одного житла.
// Використовується серверним валідатором @NoConflictingHomeConditions і фронтенд-формою
// (radio buttons всередині пари).
export const HOME_CONDITION_CONFLICTS: ReadonlyArray<readonly [HomeCondition, HomeCondition]> = [
    [HomeCondition.APARTMENT, HomeCondition.HOUSE],
    [HomeCondition.HAS_BALCONY, HomeCondition.NO_BALCONY],
    [HomeCondition.HAS_YARD, HomeCondition.NO_YARD],
    [HomeCondition.HAS_SEPARATE_PET_AREA, HomeCondition.NO_SEPARATE_PET_AREA],
    [HomeCondition.PETS_ON_FURNITURE_ALLOWED, HomeCondition.PETS_ON_FURNITURE_FORBIDDEN],
    [HomeCondition.PETS_ON_BED_ALLOWED, HomeCondition.PETS_ON_BED_FORBIDDEN],
    [HomeCondition.SMOKE_FREE, HomeCondition.HAS_SMOKERS],
    [HomeCondition.NO_KIDS, HomeCondition.HAS_KIDS],
    [HomeCondition.NO_OTHER_PETS, HomeCondition.HAS_OTHER_PETS],
];

export * from './templates';export * from './devices';
export * from './admin';
