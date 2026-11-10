import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TrackingSession } from '../entities/tracking-session.entity';
import { WalkSegment } from '../entities/walk-segment.entity';
import { Booking } from '../../bookings/entities/booking.entity';

export type TrackingRole = 'OWNER' | 'CARETAKER';

/**
 * Who is acting on tracking data.
 * Today only users (JWT) exist. Real GPS trackers will authenticate with a
 * device token later and get `{ kind: 'device', deviceId }`, so every check
 * below goes through `roleOf` and can be extended in one place.
 */
export type TrackingPrincipal = { kind: 'user'; userId: string };

/**
 * Access rules for tracking sessions, walk segments and geo data.
 * Lives in its own module (no dependency on TrackingService / GeoService),
 * so both TrackingModule and GeoModule can import it without a cycle.
 */
@Injectable()
export class TrackingAccessService {
    constructor(
        @InjectRepository(TrackingSession)
        private readonly sessionRepo: Repository<TrackingSession>,
        @InjectRepository(WalkSegment)
        private readonly segmentRepo: Repository<WalkSegment>,
    ) {}

    roleOf(booking: Pick<Booking, 'ownerId' | 'caretakerId'>, principal: TrackingPrincipal): TrackingRole | null {
        if (booking.caretakerId === principal.userId) return 'CARETAKER';
        if (booking.ownerId === principal.userId) return 'OWNER';
        return null;
    }

    /** Session with booking, or 404. Any participant (owner or caretaker) passes. */
    async assertSessionParticipant(sessionId: string, userId: string): Promise<TrackingSession> {
        const session = await this.sessionRepo.findOne({ where: { id: sessionId }, relations: ['booking'] });
        if (!session) throw new NotFoundException('Сесію трекінгу не знайдено');
        this.assertRole(session.booking, userId);
        return session;
    }

    async assertSessionCaretaker(sessionId: string, userId: string): Promise<TrackingSession> {
        const session = await this.sessionRepo.findOne({ where: { id: sessionId }, relations: ['booking'] });
        if (!session) throw new NotFoundException('Сесію трекінгу не знайдено');
        this.assertRole(session.booking, userId, 'CARETAKER');
        return session;
    }

    async assertBookingSessionParticipant(bookingId: string, userId: string): Promise<TrackingSession> {
        const session = await this.sessionRepo.findOne({ where: { bookingId }, relations: ['booking'] });
        if (!session) throw new NotFoundException('Сесію трекінгу не знайдено');
        this.assertRole(session.booking, userId);
        return session;
    }

    async assertSegmentParticipant(segmentId: string, userId: string): Promise<WalkSegment> {
        const segment = await this.findSegmentWithBooking(segmentId);
        this.assertRole(segment.session.booking, userId);
        return segment;
    }

    async assertSegmentCaretaker(segmentId: string, userId: string): Promise<WalkSegment> {
        const segment = await this.findSegmentWithBooking(segmentId);
        this.assertRole(segment.session.booking, userId, 'CARETAKER');
        return segment;
    }

    private async findSegmentWithBooking(segmentId: string): Promise<WalkSegment> {
        const segment = await this.segmentRepo.findOne({
            where: { id: segmentId },
            relations: ['session', 'session.booking'],
        });
        if (!segment) throw new NotFoundException('Прогулянку не знайдено');
        return segment;
    }

    private assertRole(booking: Booking, userId: string, required?: TrackingRole): void {
        const role = this.roleOf(booking, { kind: 'user', userId });
        if (!role) throw new ForbiddenException('Доступ заборонено: ви не є учасником цього букінгу');
        if (required && role !== required) {
            throw new ForbiddenException(
                required === 'CARETAKER'
                    ? 'Доступ заборонено: ви не є виконавцем цього букінгу'
                    : 'Доступ заборонено: ви не є власником цього букінгу',
            );
        }
    }
}
