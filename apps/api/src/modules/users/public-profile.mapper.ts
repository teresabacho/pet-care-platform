import { BookingStatus, CaretakerSkill, Language, UserRole } from '@pet-care/shared';
import { User } from '../auth/entities/user.entity';
import { CaretakerProfile } from './entities/caretaker-profile.entity';

/**
 * How much of another person's profile a viewer may see.
 * - PUBLIC: anyone, also without login (search, caretaker page, reviews).
 * - CONTACT: the other side of an accepted booking — adds phone and the full address.
 * E-mail is never part of either view; only the person themself gets it (the full entity).
 */
export enum ProfileView {
    PUBLIC = 'PUBLIC',
    CONTACT = 'CONTACT',
}

/** Booking statuses in which owner and caretaker see each other's phone and full address. */
export const CONTACT_BOOKING_STATUSES: readonly BookingStatus[] = [
    BookingStatus.CONFIRMED,
    BookingStatus.HANDOVER_PENDING,
    BookingStatus.IN_PROGRESS,
    BookingStatus.RETURN_PENDING,
    BookingStatus.COMPLETED,
];

export interface PublicCaretakerProfile {
    id: string;
    userId: string;
    bio: string | null;
    experienceYears: number | null;
    hourlyRate: number | null;
    serviceTypes: string[] | null;
    skills: CaretakerSkill[];
    languages: Language[];
    availabilityUpdatedAt: Date | null;
    addressIsPublic: boolean;
    serviceLatitude: number | null;
    serviceLongitude: number | null;
    radiusKm: number | null;
    isVerified: boolean;
    avgRating: number | null;
    reviewsCount: number;
    country: string | null;
    city: string | null;
    /** Only when the caretaker made the address public, or for the CONTACT view. */
    street?: string | null;
    apartment?: string | null;
    floor?: string | null;
    entrance?: string | null;
}

export interface PublicUser {
    id: string;
    role: UserRole | null;
    firstName: string | null;
    lastName: string | null;
    avatarUrl: string | null;
    country: string | null;
    city: string | null;
    createdAt: Date;
    caretakerProfile?: PublicCaretakerProfile | null;
    /** CONTACT view only. */
    phone?: string | null;
    street?: string | null;
    apartment?: string | null;
    floor?: string | null;
    entrance?: string | null;
}

/**
 * Whitelist of caretaker profile fields. Coordinates are taken as they are on the entity:
 * the caller obfuscates them first when the viewer must not see the exact point.
 */
export function toPublicCaretakerProfile(
    profile: CaretakerProfile,
    view: ProfileView = ProfileView.PUBLIC,
): PublicCaretakerProfile {
    const result: PublicCaretakerProfile = {
        id: profile.id,
        userId: profile.userId,
        bio: profile.bio,
        experienceYears: profile.experienceYears,
        hourlyRate: profile.hourlyRate,
        serviceTypes: profile.serviceTypes,
        skills: profile.skills,
        languages: profile.languages,
        availabilityUpdatedAt: profile.availabilityUpdatedAt,
        addressIsPublic: profile.addressIsPublic,
        serviceLatitude: profile.serviceLatitude,
        serviceLongitude: profile.serviceLongitude,
        radiusKm: profile.radiusKm,
        isVerified: profile.isVerified,
        avgRating: profile.avgRating,
        reviewsCount: profile.reviewsCount,
        country: profile.country,
        city: profile.city,
    };
    if (view === ProfileView.CONTACT) {
        result.street = profile.street;
        result.apartment = profile.apartment;
        result.floor = profile.floor;
        result.entrance = profile.entrance;
    } else if (profile.addressIsPublic) {
        // A business address (e.g. a dog hotel) the caretaker chose to show; never the flat details.
        result.street = profile.street;
    }
    return result;
}

/** Whitelist of user fields; never e-mail, password or token hashes, platform role. */
export function toPublicUser(user: User, view: ProfileView = ProfileView.PUBLIC): PublicUser {
    const result: PublicUser = {
        id: user.id,
        role: user.role,
        firstName: user.firstName ?? null,
        lastName: user.lastName ?? null,
        avatarUrl: user.avatarUrl ?? null,
        country: user.country ?? null,
        city: user.city ?? null,
        createdAt: user.createdAt,
    };
    if (user.caretakerProfile !== undefined) {
        result.caretakerProfile = user.caretakerProfile
            ? toPublicCaretakerProfile(user.caretakerProfile, view)
            : null;
    }
    if (view === ProfileView.CONTACT) {
        result.phone = user.phone ?? null;
        result.street = user.street ?? null;
        result.apartment = user.apartment ?? null;
        result.floor = user.floor ?? null;
        result.entrance = user.entrance ?? null;
    }
    return result;
}
