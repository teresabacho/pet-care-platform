import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TrackingController } from './tracking.controller';
import { TrackingGateway } from './tracking.gateway';
import { TrackingService } from './tracking.service';
import { TrackingRepository } from './tracking.repository';
import { TrackingSession } from './entities/tracking-session.entity';
import { WalkSegment } from './entities/walk-segment.entity';
import { TrackPoint } from './entities/track-point.entity';
import { GeoModule } from '../geo/geo.module';
import { AuthModule } from '../auth/auth.module';
import { GpsEmulatorService } from './emulator/gps-emulator.service';
import { PointBufferService } from './point-buffer.service';
import { TrackingAccessModule } from './access/tracking-access.module';
import { DeviceFeedService } from './devices/device-feed.service';
import { DeviceWalkResolver } from './devices/device-walk.resolver';
import { DevicePositionsListener } from './devices/device-positions.listener';
import { DevicesModule } from '../devices/devices.module';

@Module({
    imports: [
        TypeOrmModule.forFeature([TrackingSession, WalkSegment, TrackPoint]),
        GeoModule,
        AuthModule,
        TrackingAccessModule,
        // OI-192: «Почати / Завершити прогулянку» switch the pet's tracker into walk mode.
        DevicesModule,
    ],
    controllers: [TrackingController],
    providers: [
        TrackingGateway,
        TrackingService,
        TrackingRepository,
        PointBufferService,
        GpsEmulatorService,
        // Receiver devices → live walk ([J]): listens to devices.positions-received.
        DeviceFeedService,
        DeviceWalkResolver,
        DevicePositionsListener,
    ],
    exports: [TrackingService, GpsEmulatorService],
})
export class TrackingModule {}
