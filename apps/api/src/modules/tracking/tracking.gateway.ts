import { STAFF_TOKEN_KIND } from '../auth/account';
import {
    ConnectedSocket, MessageBody, OnGatewayConnection,
    SubscribeMessage, WebSocketGateway, WebSocketServer, WsException,
} from '@nestjs/websockets';
import { JwtService } from '@nestjs/jwt';
import { Server, Socket } from 'socket.io';
import { Logger, UsePipes, ValidationPipe } from '@nestjs/common';
import { TrackingService } from './tracking.service';
import { GeoService } from '../geo/geo.service';
import { SendPointDto } from './dto/send-point.dto';
import { SubscribeDto } from './dto/subscribe.dto';
import { TrackingAccessService, TrackingPrincipal } from './access/tracking-access.service';
import { wsCorsOptions } from '../../common/ws-cors';
import { TrackingSessionStatus, TrackPointSource } from '@pet-care/shared';
import { DeviceFeedService } from './devices/device-feed.service';

/** One point on its way to the buffer and the live map, whatever its source. */
export interface LivePointInput {
    // Optional stable id (device points); otherwise the buffer assigns a random one.
    id?: string;
    sessionId: string;
    walkSegmentId: string | null;
    lat: number;
    lng: number;
    altitude?: number;
    speed?: number;
    timestamp: string;
    source: TrackPointSource;
}

interface TrackingSocket extends Socket {
    data: { principal?: TrackingPrincipal };
}

const wsValidation = new ValidationPipe({
    transform: true,
    whitelist: true,
    exceptionFactory: (errors) => new WsException(`Invalid payload: ${errors.map(e => e.property).join(', ')}`),
});

// Auth: the client passes an access JWT in the handshake (`auth.token`, or `?token=`),
// same as /chat. Sockets without a valid token are disconnected.
// The GPS emulator CLI connects with the caretaker's JWT (--token).
// Device tokens for real trackers will be another TrackingPrincipal kind (see TrackingAccessService).
@WebSocketGateway({ namespace: '/tracking', cors: wsCorsOptions })
export class TrackingGateway implements OnGatewayConnection {
    private readonly logger = new Logger(TrackingGateway.name);

    @WebSocketServer()
    server: Server;

    constructor(
        private readonly trackingService: TrackingService,
        private readonly geoService: GeoService,
        private readonly access: TrackingAccessService,
        private readonly jwtService: JwtService,
        private readonly deviceFeed: DeviceFeedService,
    ) {}

    async handleConnection(client: TrackingSocket): Promise<void> {
        const token =
            (client.handshake.auth?.token as string | undefined) ??
            (client.handshake.query?.token as string | undefined);
        if (!token) {
            this.logger.warn(`Tracking WS rejected (no token): ${client.id}`);
            client.disconnect(true);
            return;
        }
        try {
            const payload = await this.jwtService.verifyAsync<{ sub: string; kind?: string }>(token);
            // Staff accounts ([L]) take part in no booking: their tokens are refused here.
            if (payload.kind === STAFF_TOKEN_KIND) {
                this.logger.warn(`Tracking WS rejected (staff token): ${client.id}`);
                client.disconnect(true);
                return;
            }
            client.data.principal = { kind: 'user', userId: payload.sub };
            client.emit('tracking:connected', { userId: payload.sub });
        } catch (err) {
            this.logger.warn(`Tracking WS auth failed: ${(err as Error).message}`);
            client.disconnect(true);
        }
    }

    // Owner or caretaker of the session's booking may watch the live track.
    @UsePipes(wsValidation)
    @SubscribeMessage('tracking:subscribe')
    async handleSubscribe(
        @MessageBody() data: SubscribeDto,
        @ConnectedSocket() client: TrackingSocket,
    ) {
        const principal = this.requirePrincipal(client);
        const session = await this.trackingService.findSessionById(data.sessionId);
        if (!session || !this.access.roleOf(session.booking, principal)) {
            throw new WsException('Forbidden: not a participant of this tracking session');
        }
        await client.join(`session:${data.sessionId}`);
        client.emit('tracking:subscribed', { sessionId: data.sessionId });
    }

    // Only the booking's caretaker may send points (the tracker is operated by the caretaker).
    @UsePipes(wsValidation)
    @SubscribeMessage('tracking:send-point')
    async handleSendPoint(
        @MessageBody() dto: SendPointDto,
        @ConnectedSocket() client: TrackingSocket,
    ) {
        const principal = this.requirePrincipal(client);
        const session = await this.trackingService.findSessionById(dto.sessionId);

        if (!session || this.access.roleOf(session.booking, principal) !== 'CARETAKER') {
            throw new WsException('Forbidden: only the caretaker of this booking can send points');
        }
        if (session.status !== TrackingSessionStatus.ACTIVE) {
            throw new WsException('Tracking session not active');
        }

        // A tracker / phone of this walk reported within the last couple of minutes: browser points
        // are a fallback for walks without devices (in practice the emulator, or the caretaker's own
        // phone a second time), so they are not stored as a third line next to real devices.
        const device = await this.deviceFeed.current(dto.sessionId);
        if (device) return { ok: true, skipped: device };

        const activeSegment = await this.trackingService.findActiveSegmentBySessionId(dto.sessionId);
        await this.publishPoint({
            ...dto,
            walkSegmentId: activeSegment?.id ?? null,
            source: TrackPointSource.BROWSER,
        });
        return { ok: true };
    }

    /**
     * Buffer a point (→ TrackPoint), push it to the session room and check the geofence.
     * Shared by `tracking:send-point`, the in-app emulator and receiver devices (DevicePositionsListener).
     * Callers have already checked access and resolved the walk segment.
     */
    async publishPoint(p: LivePointInput): Promise<void> {
        await this.trackingService.bufferPoint(
            {
                id: p.id,
                sessionId: p.sessionId,
                lat: p.lat,
                lng: p.lng,
                altitude: p.altitude,
                speed: p.speed,
                timestamp: p.timestamp,
            },
            p.walkSegmentId,
            p.source,
        );

        const room = this.server.to(`session:${p.sessionId}`);
        room.emit('tracking:live-point', {
            lat: p.lat,
            lng: p.lng,
            altitude: p.altitude ?? null,
            speed: p.speed ?? null,
            timestamp: p.timestamp,
            walkSegmentId: p.walkSegmentId,
            source: p.source,
        });

        // Geofence check: if a geofence exists and the pet is outside — alert the owner
        const isInside = await this.geoService.checkGeofence(p.lat, p.lng, p.sessionId);
        if (!isInside) {
            room.emit('tracking:geofence-alert', {
                sessionId: p.sessionId,
                lat: p.lat,
                lng: p.lng,
                timestamp: p.timestamp,
            });
        }
    }

    // Called by TrackingController after a new walk segment is created
    emitWalkStarted(sessionId: string, segmentId: string): void {
        this.server.to(`session:${sessionId}`).emit('tracking:walk-started', { sessionId, segmentId });
    }

    // Called by TrackingController after a walk segment is completed
    emitWalkEnded(sessionId: string, segmentId: string): void {
        this.server.to(`session:${sessionId}`).emit('tracking:walk-ended', { sessionId, segmentId });
    }

    private requirePrincipal(client: TrackingSocket): TrackingPrincipal {
        const principal = client.data.principal;
        if (!principal) throw new WsException('Unauthorized');
        return principal;
    }
}
