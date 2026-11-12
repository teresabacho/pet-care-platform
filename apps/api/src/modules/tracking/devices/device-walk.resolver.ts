import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { DeviceType, TrackingSessionStatus, WalkSegmentStatus } from '@pet-care/shared';
import { DEVICE_ACCESS_BOOKING_STATUSES } from '../../devices/access/device-access.policy';
import { chooseWalkTargets, FeedingDevice, WalkCandidate } from './device-walk.policy';

export interface ResolvableDevice extends FeedingDevice {
    id: string;
}

/** A receiver row ready for the tracking pipeline. Coordinates stay in memory, never in logs. */
export interface DevicePoint {
    positionId: string;
    fixTime: Date;
    lat: number;
    lng: number;
    altitude: number | null;
    speedKnots: number | null;
}

/**
 * Read-only SQL for "which running walk does this device belong to".
 * Booking statuses come from the [K2] access policy (DEVICE_ACCESS_BOOKING_STATUSES), and the
 * relations mirror DeviceAccessService: a tracker counts only for a booking of its pet booked by
 * the tracker's owner (findCaretakerBooking); a phone counts for walks run by its owner as the
 * caretaker (findOwnerWalk). So whoever may see the device during a walk is exactly who sees
 * its points on the booking map.
 */
@Injectable()
export class DeviceWalkResolver {
    constructor(private readonly dataSource: DataSource) {}

    async resolve(device: ResolvableDevice): Promise<WalkCandidate[]> {
        if (!device.isActive || !device.userId) return [];
        let relation: string;
        let params: unknown[];
        if (device.type === DeviceType.TRACKER) {
            if (!device.petId) return [];
            relation = 'b.pet_id = $4 AND b.owner_id = $5';
            params = [device.petId, device.userId];
        } else if (device.type === DeviceType.PHONE) {
            relation = 'b.caretaker_id = $4';
            params = [device.userId];
        } else {
            return [];
        }
        const rows = await this.dataSource.query<
            Array<{ bookingId: string; sessionId: string; segmentId: string; startedAt: Date }>
        >(
            `SELECT b.id AS "bookingId", s.id AS "sessionId", ws.id AS "segmentId", ws.started_at AS "startedAt"
             FROM walk_segments ws
             JOIN tracking_sessions s ON s.id = ws.session_id
             JOIN bookings b ON b.id = s.booking_id
             WHERE ws.status = $1 AND s.status = $2 AND b.status::text = ANY($3::text[])
               AND ${relation}`,
            [WalkSegmentStatus.ACTIVE, TrackingSessionStatus.ACTIVE, [...DEVICE_ACCESS_BOOKING_STATUSES], ...params],
        );
        const candidates = rows.map((r) => ({
            bookingId: r.bookingId,
            sessionId: r.sessionId,
            segmentId: r.segmentId,
            segmentStartedAt: new Date(r.startedAt),
        }));
        return chooseWalkTargets(device, candidates);
    }

    /**
     * The rows the receiver has just inserted for this device: the newest `count` by insert time.
     * One device sends over one connection, so its inserts don't interleave; and because the
     * TrackPoint id is derived from the row id, re-reading a row is harmless.
     */
    async latestPositions(deviceId: string, count: number): Promise<DevicePoint[]> {
        if (count <= 0) return [];
        const rows = await this.dataSource.query<
            Array<{ id: string; fixTime: Date; lat: number; lng: number; altitude: number | null; speedKnots: number | null }>
        >(
            `SELECT id, fix_time AS "fixTime", ST_Y(geog::geometry) AS lat, ST_X(geog::geometry) AS lng,
                    altitude, speed_knots AS "speedKnots"
             FROM device_positions
             WHERE device_id = $1
             ORDER BY imported_at DESC, fix_time DESC
             LIMIT $2`,
            [deviceId, count],
        );
        return rows
            .map((r) => ({
                positionId: r.id,
                fixTime: new Date(r.fixTime),
                lat: Number(r.lat),
                lng: Number(r.lng),
                altitude: r.altitude,
                speedKnots: r.speedKnots,
            }))
            .sort((a, b) => a.fixTime.getTime() - b.fixTime.getTime());
    }

    async findDevice(deviceId: string): Promise<ResolvableDevice | null> {
        const [row] = await this.dataSource.query<
            Array<{ id: string; type: DeviceType; userId: string | null; petId: string | null; isActive: boolean }>
        >(
            `SELECT id, type, user_id AS "userId", pet_id AS "petId", is_active AS "isActive"
             FROM devices WHERE id = $1`,
            [deviceId],
        );
        return row ?? null;
    }
}
