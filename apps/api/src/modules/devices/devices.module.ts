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
import { TrackingAccessModule } from '../tracking/access/tracking-access.module';

@Module({
    imports: [TypeOrmModule.forFeature([Device, DevicePosition, ToiletEvent, Pet, CaretakerProfile]), TrackingAccessModule],
    controllers: [DevicesController, ToiletEventsController],
    providers: [
        DevicesService,
        DevicePositionsRepository,
        ToiletEventsService,
        DeviceImportService,
        DeviceImportScheduler,
    ],
    exports: [DevicesService, DeviceImportService, DevicePositionsRepository, ToiletEventsService],
})
export class DevicesModule {}
