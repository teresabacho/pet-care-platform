import { Body, Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Post, Request, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { DeviceCommandDto, DeviceCommandType, DeviceLastPositionDto, DeviceStatusDto } from '@pet-care/shared';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { User } from '../../auth/entities/user.entity';
import { DevicesService } from '../devices.service';
import { CreateDeviceCommandDto } from '../dto/create-device-command.dto';
import { DeviceCommandsService } from './device-commands.service';
import { DeviceStatusService, toCommandDto } from './device-status.service';

/**
 * Device control ([K1]): commands, status, last position. Owner-only for now (roles: [K2]).
 * CUSTOM commands additionally need the account's email in DEVICE_ADMIN_EMAILS (comma-separated);
 * on the server an admin can also queue one with the devices CLI (`command`).
 */
@ApiTags('devices')
@Controller('devices')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class DeviceControlController {
    constructor(
        private readonly devices: DevicesService,
        private readonly commands: DeviceCommandsService,
        private readonly status: DeviceStatusService,
        private readonly config: ConfigService,
    ) {}

    @Post(':id/commands')
    @ApiOperation({ summary: 'Надіслати команду трекеру (чекає в черзі, поки трекер вийде на зв’язок)' })
    @ApiResponse({ status: 201, description: 'Команду поставлено в чергу або вже надіслано' })
    @ApiResponse({ status: 400, description: 'Пристрій не приймає команд або команда некоректна' })
    @ApiResponse({ status: 403, description: 'Не ваш пристрій / довільна команда лише для адміністратора' })
    async send(
        @Param('id', ParseUUIDPipe) id: string,
        @Request() req: { user: User },
        @Body() dto: CreateDeviceCommandDto,
    ): Promise<DeviceCommandDto> {
        const device = await this.devices.findMineById(id, req.user.id);
        if (dto.type === DeviceCommandType.CUSTOM && !this.isAdmin(req.user)) {
            throw new ForbiddenException('Довільну команду може надіслати лише адміністратор');
        }
        return toCommandDto(await this.commands.enqueue(device, dto.type, dto.text, req.user.id));
    }

    @Get(':id/commands')
    @ApiOperation({ summary: 'Останні команди пристрою та їхній стан' })
    async list(@Param('id', ParseUUIDPipe) id: string, @Request() req: { user: User }): Promise<DeviceCommandDto[]> {
        const device = await this.devices.findMineById(id, req.user.id);
        return (await this.commands.listForDevice(device.id)).map(toCommandDto);
    }

    @Get(':id/status')
    @ApiOperation({ summary: 'Стан пристрою: онлайн, час останньої точки, батарея, «шукає GPS» (без координат)' })
    async getStatus(@Param('id', ParseUUIDPipe) id: string, @Request() req: { user: User }): Promise<DeviceStatusDto> {
        return this.status.getStatus(await this.devices.findMineById(id, req.user.id));
    }

    @Get(':id/position')
    @ApiOperation({ summary: 'Остання точка пристрою (лише власник)' })
    @ApiResponse({ status: 404, description: 'Від пристрою ще немає точок' })
    async lastPosition(
        @Param('id', ParseUUIDPipe) id: string,
        @Request() req: { user: User },
    ): Promise<DeviceLastPositionDto> {
        return this.status.getLastPosition(await this.devices.findMineById(id, req.user.id));
    }

    private isAdmin(user: User): boolean {
        const admins = (this.config.get<string>('DEVICE_ADMIN_EMAILS') ?? '')
            .split(',')
            .map((e) => e.trim().toLowerCase())
            .filter(Boolean);
        return admins.includes(user.email.toLowerCase());
    }
}
