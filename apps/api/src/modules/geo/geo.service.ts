import { pickMainSource, TrackPointSource } from '@pet-care/shared';
import { createHash } from 'crypto';
import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { GeoRepository } from './geo.repository';
import { CreateGeofenceDto } from './dto/create-geofence.dto';
import { Geofence } from './entities/geofence.entity';
import { TrackingSession } from '../tracking/entities/tracking-session.entity';
import { TrackingAccessService } from '../tracking/access/tracking-access.service';

const OBFUSCATION_MIN_METERS = 200;
const OBFUSCATION_MAX_METERS = 500;
const METERS_PER_DEGREE_LAT = 111320;

@Injectable()
export class GeoService {
    constructor(
        private readonly geoRepository: GeoRepository,
        @InjectRepository(TrackingSession)
        private readonly sessionRepo: Repository<TrackingSession>,
        private readonly access: TrackingAccessService,
    ) {}

    // Детермінований обфускований offset 200–500м для приватної адреси доглядальника.
    // Той самий seed (caretakerProfileId) → той самий результат, щоб маркер не «стрибав»
    // між запитами. Реальні координати все ще використовуються серверним ST_DWithin.
    obfuscateLocation(lat: number, lng: number, seed: string): { latitude: number; longitude: number } {
        const hash = createHash('sha256').update(seed).digest();
        const angle = (hash.readUInt32BE(0) / 0xffffffff) * 2 * Math.PI;
        const distanceMeters =
            OBFUSCATION_MIN_METERS +
            (hash.readUInt32BE(4) / 0xffffffff) * (OBFUSCATION_MAX_METERS - OBFUSCATION_MIN_METERS);

        const latRad = (lat * Math.PI) / 180;
        const dLat = (distanceMeters * Math.cos(angle)) / METERS_PER_DEGREE_LAT;
        const dLng =
            (distanceMeters * Math.sin(angle)) / (METERS_PER_DEGREE_LAT * Math.cos(latRad));

        return {
            latitude: lat + dLat,
            longitude: lng + dLng,
        };
    }

    async createGeofence(userId: string, dto: CreateGeofenceDto): Promise<Geofence> {
        const session = await this.sessionRepo.findOne({
            where: { id: dto.sessionId },
            relations: ['booking'],
        });
        if (!session) throw new NotFoundException('Сесію трекінгу не знайдено');
        if (session.booking.ownerId !== userId) {
            throw new ForbiddenException('Тільки власник може встановити геозону');
        }
        return this.geoRepository.createGeofence(dto);
    }

    async getGeofenceBySession(sessionId: string, userId: string): Promise<Geofence | null> {
        await this.access.assertSessionParticipant(sessionId, userId);
        return this.geoRepository.findBySessionId(sessionId);
    }

    // Only the owner sets the geofence (see createGeofence), so only the owner removes it.
    async deleteGeofence(id: string, userId: string): Promise<void> {
        const geofence = await this.geoRepository.findById(id);
        if (!geofence) throw new NotFoundException('Геозону не знайдено');
        const session = await this.access.assertSessionParticipant(geofence.sessionId, userId);
        if (session.booking.ownerId !== userId) {
            throw new ForbiddenException('Тільки власник може видалити геозону');
        }
        await this.geoRepository.delete(id);
    }

    // Internal (gateway) — no user context, access is checked by the caller.
    async checkGeofence(lat: number, lng: number, sessionId: string): Promise<boolean> {
        return this.geoRepository.isPointInsideGeofence(lat, lng, sessionId);
    }

    // Stats, route and deviation describe the walk's main source only (tracker > phone > browser,
    // pickMainSource): a tracker and a phone on the same walk are two lines, not one.
    private async mainSource(segmentId: string): Promise<TrackPointSource | null> {
        return pickMainSource(await this.geoRepository.countPointsBySource(segmentId));
    }

    async getWalkStats(segmentId: string, userId: string) {
        await this.access.assertSegmentParticipant(segmentId, userId);
        const source = await this.mainSource(segmentId);
        return { ...(await this.geoRepository.getWalkStats(segmentId, source)), source };
    }

    async getSessionStats(sessionId: string, userId: string) {
        await this.access.assertSessionParticipant(sessionId, userId);
        return this.geoRepository.getSessionStats(sessionId);
    }

    async getRouteGeoJSON(segmentId: string, userId: string) {
        await this.access.assertSegmentParticipant(segmentId, userId);
        return this.geoRepository.getRouteGeoJSON(segmentId, await this.mainSource(segmentId));
    }

    async getMaxDeviation(
        segmentId: string,
        geofenceId: string,
        userId: string,
    ): Promise<{ maxDeviationMeters: number }> {
        const segment = await this.access.assertSegmentParticipant(segmentId, userId);
        // The geofence must belong to the same session, otherwise this would reveal
        // distances to a foreign geofence centre.
        const geofence = await this.geoRepository.findById(geofenceId);
        if (!geofence || geofence.sessionId !== segment.sessionId) {
            throw new NotFoundException('Геозону не знайдено');
        }
        const maxDeviationMeters = await this.geoRepository.getMaxDeviation(
            segmentId,
            geofenceId,
            await this.mainSource(segmentId),
        );
        return { maxDeviationMeters };
    }
}
