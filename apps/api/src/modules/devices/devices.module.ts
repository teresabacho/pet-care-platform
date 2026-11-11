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

@Module({
    imports: [
        TypeOrmModule.forFeature([Device, DevicePosition, DeviceCommand, DeviceState, ToiletEvent, Pet, CaretakerProfile]),
        TrackingAccessModule,
    ],
    controllers: [DevicesController, DeviceControlController, ToiletEventsController],
    providers: [
        DevicesService,
        DevicePositionsRepository,
        ToiletEventsService,
        DeviceImportService,
        DeviceImportScheduler,
        DeviceConnections,
        DeviceCommandsService,
        DeviceStatusService,
    ],
    exports: [
        DevicesService,
        DeviceImportService,
        DevicePositionsRepository,
        ToiletEventsService,
        DeviceConnections,
        DeviceCommandsService,
        DeviceStatusService,
    ],
})
export class DevicesModule {}
