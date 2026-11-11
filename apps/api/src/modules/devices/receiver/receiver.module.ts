import { Module } from '@nestjs/common';
import { DevicesModule } from '../devices.module';
import { ReceiverService } from './receiver.service';
import { ReceiverServer } from './receiver.server';
import { TraccarRelay } from './traccar-relay';

// Own GPS receiver. Separate from DevicesModule so the devices CLI (which loads DevicesModule)
// never binds the device ports. Imported by AppModule only.
@Module({
    imports: [DevicesModule],
    providers: [ReceiverService, ReceiverServer, TraccarRelay],
})
export class ReceiverModule {}
