import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { User } from '../auth/entities/user.entity';
import { Session } from '../auth/entities/session.entity';
import { DevicesModule } from '../devices/devices.module';
import { Device } from '../devices/entities/device.entity';
import { StaffInvite } from './entities/staff-invite.entity';
import { StaffAccountsService } from './staff-accounts.service';
import { AdminDevicesService } from './admin-devices.service';
import { AdminUsersService } from './admin-users.service';
import { AdminAuthController } from './admin-auth.controller';
import { AdminPanelController } from './admin-panel.controller';

/** Staff accounts, invites and the admin panel API ([L]). */
@Module({
    imports: [TypeOrmModule.forFeature([User, Session, StaffInvite, Device]), AuthModule, DevicesModule],
    controllers: [AdminAuthController, AdminPanelController],
    providers: [StaffAccountsService, AdminDevicesService, AdminUsersService],
    exports: [StaffAccountsService],
})
export class AdminModule {}
