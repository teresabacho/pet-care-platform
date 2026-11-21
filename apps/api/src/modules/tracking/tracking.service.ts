import {BadRequestException, ConflictException, Injectable, Logger} from '@nestjs/common';
import {Cron, Interval} from '@nestjs/schedule';
import {ConfigService} from '@nestjs/config';
import {TrackingRepository} from './tracking.repository';
import {TrackingSession} from './entities/tracking-session.entity';
import {WalkSegment} from './entities/walk-segment.entity';
import {SendPointDto} from './dto/send-point.dto';
import {PointBufferService} from './point-buffer.service';
import {TrackingAccessService} from './access/tracking-access.service';
import {WalkTrackerCommandsService} from '../devices/control/walk-tracker-commands.service';
import {TrackingSessionStatus, TrackPointSource, WalkSegmentStatus} from '@pet-care/shared';

@Injectable()
export class TrackingService {
    private readonly logger = new Logger(TrackingService.name);

    constructor(
        private readonly trackingRepository: TrackingRepository,
        private readonly configService: ConfigService,
        private readonly pointBuffer: PointBufferService,
        private readonly access: TrackingAccessService,
        private readonly walkTracker: WalkTrackerCommandsService,
    ) {}

    // TrackingSession is created when both parties confirm handover (Phase 3.5)
    // WalkSegments are always created manually by the caretaker regardless of service type
    createSession(bookingId: string): Promise<TrackingSession> {
        return this.trackingRepository.createSession(bookingId);
    }

    async completeSession(bookingId: string): Promise<void> {
        await this.closeSession(bookingId, TrackingSessionStatus.COMPLETED);
    }

    // OI-198: cancelling an IN_PROGRESS booking closes a running walk the same way as completing it.
    async cancelSession(bookingId: string): Promise<void> {
        await this.closeSession(bookingId, TrackingSessionStatus.CANCELLED);
    }

    private async closeSession(
        bookingId: string,
        status: TrackingSessionStatus.COMPLETED | TrackingSessionStatus.CANCELLED,
    ): Promise<void> {
        const session = await this.trackingRepository.findSessionByBookingId(bookingId);
        if (!session) return;

        // Same as completeWalkSegment: points still in Redis must reach track_points
        // before ST_Length, otherwise distanceMeters is too low.
        await this.pointBuffer.flushSession(session.id);

        const openSegments = await this.trackingRepository.findActiveSegmentsBySessionId(session.id);
        for (const segment of openSegments) {
            const distances = await this.trackingRepository.computeSegmentDistances(segment.id);
            await this.trackingRepository.completeSegment(segment.id, distances);
        }

        await this.trackingRepository.updateSessionStatus(session.id, status, new Date());

        // OI-193 / OI-198: walks closed here would leave the tracker in walk mode (10 s fixes,
        // battery gone in about a day). The system sends STOP_WALK; it never blocks the booking.
        for (const segment of openSegments) {
            await this.walkTracker.onWalkClosedBySystem(segment.id).catch((err: unknown) => {
                this.logger.warn(`walk ${segment.id}: system STOP_WALK skipped: ${err instanceof Error ? err.message : String(err)}`);
            });
        }
    }

    async startWalkSegment(sessionId: string, caretakerId: string): Promise<WalkSegment> {
        // 404 if missing, 403 if the user is not this booking's caretaker
        const session = await this.access.assertSessionCaretaker(sessionId, caretakerId);
        if (session.status !== TrackingSessionStatus.ACTIVE) {
            throw new BadRequestException('Сесія трекінгу не активна');
        }

        const existing = await this.trackingRepository.findActiveSegmentBySessionId(sessionId);
        if (existing) throw new ConflictException('Активна прогулянка вже існує');

        return this.trackingRepository.createWalkSegment(sessionId);
    }

    async completeWalkSegment(segmentId: string, caretakerId: string): Promise<WalkSegment> {
        const segment = await this.access.assertSegmentCaretaker(segmentId, caretakerId);
        if (segment.status !== WalkSegmentStatus.ACTIVE) {
            throw new BadRequestException('Прогулянка вже завершена');
        }

        // Flush this session's buffer first, otherwise ST_Length misses the points
        // that are still in Redis. Waits for a concurrent interval flush to finish.
        await this.pointBuffer.flushSession(segment.sessionId);

        const distances = await this.trackingRepository.computeSegmentDistances(segmentId);
        await this.trackingRepository.completeSegment(segmentId, distances);
        return this.trackingRepository.findSegmentById(segmentId) as Promise<WalkSegment>;
    }

    async getSessionByBookingId(
        bookingId: string,
        userId: string,
    ): Promise<{ session: TrackingSession; segments: WalkSegment[] }> {
        const session = await this.access.assertBookingSessionParticipant(bookingId, userId);
        const segments = await this.trackingRepository.findSegmentsBySessionId(session.id);
        // The booking relation was loaded only for the access check; keep the old response shape.
        return { session: { ...session, booking: undefined } as unknown as TrackingSession, segments };
    }

    // The DB stores latitude/longitude, but the frontend (like the WS event
    // tracking:live-point) uses short lat/lng. Map here so both channels share one contract.
    async getPoints(sessionId: string, userId: string, segmentId?: string): Promise<Array<{
        id: string;
        sessionId: string;
        walkSegmentId: string | null;
        lat: number;
        lng: number;
        altitude: number | null;
        speed: number | null;
        timestamp: Date;
        source: TrackPointSource;
    }>> {
        await this.access.assertSessionParticipant(sessionId, userId);
        const points = await this.trackingRepository.findPointsBySessionId(sessionId, segmentId);
        return points.map(p => ({
            id: p.id,
            sessionId: p.sessionId,
            walkSegmentId: p.walkSegmentId,
            lat: p.latitude,
            lng: p.longitude,
            altitude: p.altitude,
            speed: p.speed,
            timestamp: p.timestamp,
            source: p.source,
        }));
    }

    // Called by TrackingGateway.publishPoint (WebSocket, in-app emulator, receiver devices): buffer a point in Redis.
    // `id` is optional: device points pass a stable id so a repeated receiver row is not stored twice.
    bufferPoint(
        dto: SendPointDto & { id?: string },
        walkSegmentId: string | null,
        source: TrackPointSource,
    ): Promise<void> {
        return this.pointBuffer.push({
            id: dto.id,
            sessionId: dto.sessionId,
            walkSegmentId,
            lat: dto.lat,
            lng: dto.lng,
            altitude: dto.altitude ?? null,
            speed: dto.speed ?? null,
            timestamp: dto.timestamp,
            source,
        });
    }

    // Flush all buffered points from Redis into PostgreSQL every 10 seconds
    @Interval(10000)
    flushPointBuffer(): Promise<void> {
        return this.pointBuffer.flushAll();
    }

    // Delete background GPS points (walkSegmentId = NULL) older than TTL every hour
    @Cron('0 * * * *')
    async cleanupOldBackgroundPoints(): Promise<void> {
        const ttlHours = this.configService.get<number>('BACKGROUND_POINTS_TTL_HOURS', 12);
        await this.trackingRepository.deleteOldBackgroundPoints(ttlHours);
    }

    // Used by gateway to find active walk segment when routing incoming points
    findActiveSegmentBySessionId(sessionId: string): Promise<WalkSegment | null> {
        return this.trackingRepository.findActiveSegmentBySessionId(sessionId);
    }

    findSessionById(id: string): Promise<TrackingSession | null> {
        return this.trackingRepository.findSessionById(id);
    }

    findSegmentById(id: string): Promise<WalkSegment | null> {
        return this.trackingRepository.findSegmentById(id);
    }

    findSessionByBookingId(bookingId: string): Promise<TrackingSession | null> {
        return this.trackingRepository.findSessionByBookingId(bookingId);
    }
}
