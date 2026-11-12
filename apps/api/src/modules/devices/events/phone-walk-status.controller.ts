import { Controller, Get, Param, ParseUUIDPipe, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PhoneWalkStatusDto } from '@pet-care/shared';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { User } from '../../auth/entities/user.entity';
import { DeviceAccessService } from '../access/device-access.service';
import { DeviceAction } from '../access/device-access.policy';
import { PhoneWalkStatusService } from './phone-walk-status.service';

/** "Phone sends / doesn't send" for the caretaker's phone ([M]). Times only, never coordinates. */
@ApiTags('devices')
@Controller()
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class PhoneWalkStatusController {
    constructor(
        private readonly access: DeviceAccessService,
        private readonly phoneStatus: PhoneWalkStatusService,
    ) {}

    @Get('bookings/:bookingId/phone-status')
    @ApiOperation({
        summary:
            'Чи надсилає телефон доглядальника точки (доглядальник — завжди; власник тварини — лише під час прогулянки) і чи не мовчить він під час прогулянки',
    })
    @ApiResponse({ status: 200, description: 'Стан телефона, без координат' })
    @ApiResponse({ status: 403, description: 'Не учасник замовлення' })
    @ApiResponse({ status: 404, description: 'Замовлення не знайдено' })
    forBooking(
        @Param('bookingId', ParseUUIDPipe) bookingId: string,
        @Request() req: { user: User },
    ): Promise<PhoneWalkStatusDto> {
        return this.phoneStatus.forBooking(bookingId, req.user.id);
    }

    @Get('devices/:id/walk-status')
    @ApiOperation({ summary: 'Власний телефон доглядальника: чи надсилає точки і чи не мовчить під час прогулянки' })
    @ApiResponse({ status: 200, description: 'Стан телефона, без координат' })
    @ApiResponse({ status: 403, description: 'Лише власник телефона' })
    @ApiResponse({ status: 404, description: 'Пристрій не знайдено' })
    async forOwnPhone(@Param('id', ParseUUIDPipe) id: string, @Request() req: { user: User }): Promise<PhoneWalkStatusDto> {
        const { device } = await this.access.require(req.user, id, DeviceAction.MANAGE);
        return this.phoneStatus.forOwnPhone(device);
    }
}
