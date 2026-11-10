import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { GeoController } from './geo.controller';
import { GeoService } from './geo.service';
import { GeoRepository } from './geo.repository';
import { Geofence } from './entities/geofence.entity';
import { TrackingSession } from '../tracking/entities/tracking-session.entity';
import { TrackingAccessModule } from '../tracking/access/tracking-access.module';

@Module({
    imports: [TypeOrmModule.forFeature([Geofence, TrackingSession]), TrackingAccessModule],
    controllers: [GeoController],
    providers: [GeoService, GeoRepository],
    exports: [GeoService],
})
export class GeoModule {}
