import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, In, Not, Repository } from 'typeorm';
import { BookingStatus, ServiceType } from '@pet-care/shared';
import { Booking } from '../entities/booking.entity';
import { CaretakerProfile } from '../../users/entities/caretaker-profile.entity';
import { GeoPoint } from '../../routing/routing.types';
import { checkReachability, describeViolation, ScheduledVisit } from './reachability';
import { TRAVEL_TIME_PROVIDER, TravelTimeProvider } from './travel-time.provider';

/** Bookings that still hold the sitter's time. */
const BUSY_STATUSES = [
    BookingStatus.PENDING,
    BookingStatus.CONFIRMED,
    BookingStatus.HANDOVER_PENDING,
    BookingStatus.IN_PROGRESS,
    BookingStatus.RETURN_PENDING,
];

/** At confirmation, other PENDING requests may still be declined, so only accepted ones count. */
const ACCEPTED_STATUSES = BUSY_STATUSES.filter((s) => s !== BookingStatus.PENDING);

/**
 * Neighbours are searched only this far around the candidate: a longer gap is always enough
 * to cross a city, and the window keeps the query to "that day" without timezone maths.
 */
const NEIGHBOUR_WINDOW_MS = 12 * 60 * 60 * 1000;

export interface ReachabilityCandidate {
    /** Set when re-checking an existing booking (confirmation), so it is not its own neighbour. */
    id?: string;
    caretakerId: string;
    serviceType: ServiceType;
    scheduledStart: Date;
    scheduledEnd: Date;
    locationLatitude: number | null;
    locationLongitude: number | null;
}

/**
 * Booking integration level «б»: before a booking is created or confirmed, check that the
 * sitter can physically get there from the neighbouring booking (and on to the next one)
 * using OSRM travel time. Pure rules live in `reachability.ts`.
 */
@Injectable()
export class BookingReachabilityService {
    private readonly logger = new Logger(BookingReachabilityService.name);
    private readonly bufferMinutes: number;
    private readonly enabled: boolean;
    private readonly timeZone: string;

    constructor(
        config: ConfigService,
        @Inject(TRAVEL_TIME_PROVIDER) private readonly travel: TravelTimeProvider,
        @InjectRepository(Booking) private readonly bookingRepo: Repository<Booking>,
        @InjectRepository(CaretakerProfile) private readonly profileRepo: Repository<CaretakerProfile>,
    ) {
        this.bufferMinutes = Number(config.get<number>('BOOKING_TRAVEL_BUFFER_MIN', 10));
        this.timeZone = config.get<string>('BOOKING_TIMEZONE', 'Europe/Kyiv');
        this.enabled = config.get<string>('BOOKING_REACHABILITY_CHECK', 'true') !== 'false';
    }

    /** Throws 409 with a Ukrainian explanation when the sitter cannot make it in time. */
    async assertReachable(candidate: ReachabilityCandidate, mode: 'create' | 'confirm'): Promise<void> {
        if (!this.enabled) return;

        const statuses = mode === 'create' ? BUSY_STATUSES : ACCEPTED_STATUSES;
        const others = await this.findNearbyBookings(candidate, statuses);
        if (others.length === 0) return;

        const sitterBase = await this.getSitterBase(candidate.caretakerId);
        const toVisit = (b: ReachabilityCandidate & { id: string }): ScheduledVisit => ({
            id: b.id,
            start: b.scheduledStart,
            end: b.scheduledEnd,
            location: resolveLocation(b, sitterBase),
        });

        const result = await checkReachability(
            toVisit({ ...candidate, id: candidate.id ?? 'new' }),
            others.map(toVisit),
            (from, to) => this.travel.durationSeconds(from, to),
            { bufferMinutes: this.bufferMinutes },
        );

        for (const skip of result.skipped) {
            const text = `Reachability check skipped (${skip.reason}) between booking ${candidate.id ?? '(new)'} and ${skip.other.id}`;
            // Both cases let the booking through. NO_LOCATION can only come from legacy rows
            // (new bookings always have a point), TRAVEL_TIME_UNAVAILABLE = OSRM down — a known
            // weakness, left as future work.
            this.logger.warn(
                skip.reason === 'TRAVEL_TIME_UNAVAILABLE'
                    ? `${text}: ${skip.error ?? 'unknown error'} — booking allowed`
                    : `${text}: a booking has no location (legacy row) — booking allowed`,
            );
        }

        if (result.violation) {
            throw new ConflictException(describeViolation(result.violation, this.bufferMinutes, this.timeZone));
        }
    }

    private findNearbyBookings(candidate: ReachabilityCandidate, statuses: BookingStatus[]): Promise<Booking[]> {
        const from = new Date(candidate.scheduledStart.getTime() - NEIGHBOUR_WINDOW_MS);
        const to = new Date(candidate.scheduledEnd.getTime() + NEIGHBOUR_WINDOW_MS);
        return this.bookingRepo
            .createQueryBuilder('b')
            .where('b.caretaker_id = :caretakerId', { caretakerId: candidate.caretakerId })
            .andWhere({ status: In(statuses), ...(candidate.id ? { id: Not(candidate.id) } : {}) })
            .andWhere(
                new Brackets((qb) =>
                    qb.where('b.scheduled_end > :from', { from }).andWhere('b.scheduled_start < :to', { to }),
                ),
            )
            .getMany();
    }

    /** The sitter's own service location (where BOARDING happens), null if not set. */
    async getSitterBase(caretakerId: string): Promise<GeoPoint | null> {
        const profile = await this.profileRepo.findOne({ where: { userId: caretakerId } });
        if (profile?.serviceLatitude == null || profile.serviceLongitude == null) return null;
        return { lat: profile.serviceLatitude, lng: profile.serviceLongitude };
    }
}

/**
 * Where the service happens: the point stored on the booking (owner's address, chosen in the
 * booking form); for BOARDING the pet stays at the sitter's place, so the sitter's own
 * service location is used. Unknown (legacy rows only) → null, the pair is skipped.
 */
export function resolveLocation(
    booking: Pick<ReachabilityCandidate, 'serviceType' | 'locationLatitude' | 'locationLongitude'>,
    sitterBase: GeoPoint | null,
): GeoPoint | null {
    if (booking.locationLatitude != null && booking.locationLongitude != null) {
        return { lat: booking.locationLatitude, lng: booking.locationLongitude };
    }
    if (booking.serviceType === ServiceType.BOARDING) return sitterBase;
    return null;
}
