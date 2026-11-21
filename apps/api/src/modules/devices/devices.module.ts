import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Device } from './entities/device.entity';
import { DevicePosition } from './entities/device-position.entity';
import { ToiletEvent } from './entities/toilet-event.entity';
import { Pet } from '../pets/entities/pet.entity';
import { CaretakerProfile } from '../users/entities/caretaker-profile.entity';
import { DevicesService } from './devices.service';
import { DevicesController } from './devices.controller';
import { DevicePositionsRepository } from './device-positions.repository';
import { ToiletEventsService } from './toilet-events.service';
import { ToiletEventsController } from './toilet-events.controller';
import { DeviceImportService } from './import/device-import.service';
import { DeviceImportScheduler } from './import/device-import.scheduler';
import { DeviceCommand } from './entities/device-command.entity';
import { DeviceState } from './entities/device-state.entity';
import { DeviceConnections } from './control/device-connections';
import { DeviceCommandsService } from './control/device-commands.service';
import { DeviceStatusService } from './control/device-status.service';
import { DeviceControlController } from './control/device-control.controller';
import { TrackingAccessModule } from '../tracking/access/tracking-access.module';
import { User } from '../auth/entities/user.entity';
import { Booking } from '../bookings/entities/booking.entity';
import { WalkSegment } from '../tracking/entities/walk-segment.entity';
import { DeviceModel } from './entities/device-model.entity';
import { DeviceSupportGrant } from './entities/device-support-grant.entity';
import { DeviceAccessLog } from './entities/device-access-log.entity';
import { DeviceClaimAttempt } from './entities/device-claim-attempt.entity';
import { DeviceAccessService } from './access/device-access.service';
import { DeviceTrackService } from './access/device-track.service';
import { WalkAnalysisService } from './analysis/walk-analysis.service';
import { SegmentStopsService } from './analysis/segment-stops.service';
import { DeviceSupportService } from './access/device-support.service';
import { DeviceCatalogService } from './catalog/device-catalog.service';
import { DeviceAdminController, DeviceModelsController } from './catalog/device-admin.controller';
import { DeviceEvent } from './events/device-event.entity';
import { DeviceEventRead } from './events/device-event-read.entity';
import { DeviceEventsService } from './events/device-events.service';
import { DeviceEventsScheduler } from './events/device-events.scheduler';
import { PhoneWalkStatusService } from './events/phone-walk-status.service';
import { PhoneWalkStatusController } from './events/phone-walk-status.controller';
import { WalkTrackerCommandsService } from './control/walk-tracker-commands.service';
import { WalkTrackerController } from './control/walk-tracker.controller';

@Module({
    imports: [
        TypeOrmModule.forFeature([
            Device,
            DevicePosition,
            DeviceCommand,
            DeviceState,
            ToiletEvent,
            DeviceModel,
            DeviceSupportGrant,
            DeviceAccessLog,
            DeviceClaimAttempt,
            DeviceEvent,
            DeviceEventRead,
            Pet,
            CaretakerProfile,
            User,
            // Read-only: the access policy checks active bookings and running walks.
            Booking,
            WalkSegment,
        ]),
        TrackingAccessModule,
    ],
    controllers: [
        DevicesController,
        DeviceControlController,
        ToiletEventsController,
        DeviceAdminController,
        DeviceModelsController,
        PhoneWalkStatusController,
        WalkTrackerController,
    ],
    providers: [
        DevicesService,
        DevicePositionsRepository,
        ToiletEventsService,
        DeviceImportService,
        DeviceImportScheduler,
        DeviceConnections,
        DeviceCommandsService,
        DeviceStatusService,
        DeviceAccessService,
        DeviceTrackService,
        WalkAnalysisService,
        SegmentStopsService,
        DeviceSupportService,
        DeviceCatalogService,
        DeviceEventsService,
        DeviceEventsScheduler,
        PhoneWalkStatusService,
        WalkTrackerCommandsService,
    ],
    exports: [
        DevicesService,
        DeviceImportService,
        DevicePositionsRepository,
        ToiletEventsService,
        DeviceConnections,
        DeviceCommandsService,
        DeviceStatusService,
        DeviceAccessService,
        DeviceCatalogService,
        DeviceTrackService,
        WalkAnalysisService,
        DeviceEventsService,
        WalkTrackerCommandsService,
    ],
})
export class DevicesModule {}
