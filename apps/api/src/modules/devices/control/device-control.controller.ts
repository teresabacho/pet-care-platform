import {
    BadRequestException,
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    Param,
    ParseUUIDPipe,
    Post,
    Query,
    Request,
    UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
    DeviceAccessLogEntryDto,
    DeviceCommandDto,
    DeviceCommandType,
    DeviceLastPositionDto,
    DeviceStatusDto,
    DeviceSupportGrantDto,
    DeviceTrackDto,
    WalkAnalysisDto,
} from '@pet-care/shared';
import { WalkAnalysisService, WALK_ANALYSIS_MAX_RANGE_MS } from '../analysis/walk-analysis.service';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { User } from '../../auth/entities/user.entity';
import { CreateDeviceCommandDto } from '../dto/create-device-command.dto';
import { CreateSupportGrantDto, TrackQueryDto, WalkAnalysisQueryDto } from '../dto/device-access.dto';
import { DeviceAccessService } from '../access/device-access.service';
import { DeviceAction } from '../access/device-access.policy';
import { DeviceTrackService, TRACK_MAX_RANGE_MS } from '../access/device-track.service';
import { DeviceSupportService } from '../access/device-support.service';
import { DeviceCommandsService } from './device-commands.service';
import { DeviceStatusService, toCommandDto } from './device-status.service';

/**
 * Device control ([K1]) and access-controlled reads ([K2]): commands, technical status,
 * last position, track history, support access. Every endpoint asks DeviceAccessService first.
 */
@ApiTags('devices')
@Controller('devices')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class DeviceControlController {
    constructor(
        private readonly access: DeviceAccessService,
        private readonly commands: DeviceCommandsService,
        private readonly status: DeviceStatusService,
        private readonly track: DeviceTrackService,
        private readonly support: DeviceSupportService,
        private readonly walks: WalkAnalysisService,
    ) {}

    @Post(':id/commands')
    @ApiOperation({
        summary: 'Надіслати команду трекеру (власник; доглядальник — під час замовлення; довільна — адміністратор)',
    })
    @ApiResponse({ status: 201, description: 'Команду поставлено в чергу або вже надіслано' })
    @ApiResponse({ status: 400, description: 'Пристрій не приймає команд або команда некоректна' })
    @ApiResponse({ status: 403, description: 'Немає права керувати / довільна команда лише для адміністратора' })
    @ApiResponse({ status: 404, description: 'Пристрій не знайдено' })
    async send(
        @Param('id', ParseUUIDPipe) id: string,
        @Request() req: { user: User },
        @Body() dto: CreateDeviceCommandDto,
    ): Promise<DeviceCommandDto> {
        const action = dto.type === DeviceCommandType.CUSTOM ? DeviceAction.SEND_CUSTOM_COMMAND : DeviceAction.SEND_COMMAND;
        const { device } = await this.access.require(req.user, id, action);
        return toCommandDto(await this.commands.enqueue(device, dto.type, dto.text, req.user.id));
    }

    @Get(':id/commands')
    @ApiOperation({ summary: 'Останні команди пристрою та їхній стан (без координат)' })
    @ApiResponse({ status: 200, description: 'До 20 останніх команд' })
    @ApiResponse({ status: 403, description: 'Немає доступу' })
    async list(@Param('id', ParseUUIDPipe) id: string, @Request() req: { user: User }): Promise<DeviceCommandDto[]> {
        const { device } = await this.access.require(req.user, id, DeviceAction.VIEW_STATUS);
        return (await this.commands.listForDevice(device.id)).map(toCommandDto);
    }

    @Get(':id/status')
    @ApiOperation({
        summary: 'Стан пристрою: онлайн, час останньої точки, батарея, «шукає GPS» (без координат; також для підтримки)',
    })
    @ApiResponse({ status: 200, description: 'Технічний стан' })
    @ApiResponse({ status: 403, description: 'Немає доступу' })
    async getStatus(@Param('id', ParseUUIDPipe) id: string, @Request() req: { user: User }): Promise<DeviceStatusDto> {
        const { device } = await this.access.require(req.user, id, DeviceAction.VIEW_STATUS);
        return this.status.getStatus(device);
    }

    @Get(':id/position')
    @ApiOperation({ summary: 'Остання точка пристрою, доступна вам (підтримка — лише з дозволом власника, читання записується)' })
    @ApiResponse({ status: 200, description: 'Остання точка' })
    @ApiResponse({ status: 403, description: 'Немає доступу до координат' })
    @ApiResponse({ status: 404, description: 'Доступних точок немає' })
    async lastPosition(
        @Param('id', ParseUUIDPipe) id: string,
        @Request() req: { user: User },
    ): Promise<DeviceLastPositionDto> {
        const access = await this.access.require(req.user, id, DeviceAction.VIEW_POSITIONS);
        return this.track.getLastPosition(access, req.user);
    }

    @Get(':id/track')
    @ApiOperation({
        summary: 'Маршрут пристрою за проміжок часу (до 7 діб), за тими самими правилами доступу; великий — проріджується',
    })
    @ApiResponse({ status: 200, description: 'Точки в хронологічному порядку' })
    @ApiResponse({ status: 400, description: 'Некоректний проміжок' })
    @ApiResponse({ status: 403, description: 'Немає доступу до координат' })
    async getTrack(
        @Param('id', ParseUUIDPipe) id: string,
        @Request() req: { user: User },
        @Query() q: TrackQueryDto,
    ): Promise<DeviceTrackDto> {
        if (q.to <= q.from) throw new BadRequestException('Кінець проміжку має бути пізніше за початок');
        if (q.to.getTime() - q.from.getTime() > TRACK_MAX_RANGE_MS) {
            throw new BadRequestException('Проміжок не може бути довшим за 7 діб');
        }
        const access = await this.access.require(req.user, id, DeviceAction.VIEW_POSITIONS);
        return this.track.getTrack(access, req.user, q.from, q.to, q.maxPoints);
    }

    @Get(':id/walk-analysis')
    @ApiOperation({
        summary:
            'Аналіз прогулянки: очищений трек, зупинки (собака стояла ≥ 30 с у радіусі 10 м) і «туалети» за проміжок до 26 год; ті самі правила доступу, що й для маршруту',
    })
    @ApiResponse({ status: 200, description: 'Трек частинами, зупинки, туалети; приватні зони вже вирізано' })
    @ApiResponse({ status: 400, description: 'Некоректний проміжок або параметри' })
    @ApiResponse({ status: 403, description: 'Немає доступу до координат' })
    @ApiResponse({ status: 404, description: 'Пристрій не знайдено' })
    async walkAnalysis(
        @Param('id', ParseUUIDPipe) id: string,
        @Request() req: { user: User },
        @Query() q: WalkAnalysisQueryDto,
    ): Promise<WalkAnalysisDto> {
        if (q.to <= q.from) throw new BadRequestException('Кінець проміжку має бути пізніше за початок');
        if (q.to.getTime() - q.from.getTime() > WALK_ANALYSIS_MAX_RANGE_MS) {
            throw new BadRequestException('Проміжок для аналізу прогулянки не може бути довшим за 26 год');
        }
        const access = await this.access.require(req.user, id, DeviceAction.VIEW_POSITIONS);
        return this.walks.analyse(access, req.user, q.from, q.to, { epsM: q.epsM, minStopS: q.minStopS });
    }

    @Post(':id/support-access')
    @ApiOperation({ summary: 'Надати підтримці доступ до координат на N год (за замовчуванням 24); лише власник' })
    @ApiResponse({ status: 201, description: 'Доступ надано (попередній, якщо був, замінено)' })
    @ApiResponse({ status: 403, description: 'Не ваш пристрій' })
    async grantSupport(
        @Param('id', ParseUUIDPipe) id: string,
        @Request() req: { user: User },
        @Body() dto: CreateSupportGrantDto,
    ): Promise<DeviceSupportGrantDto> {
        const { device } = await this.access.require(req.user, id, DeviceAction.MANAGE_SUPPORT_ACCESS);
        return this.support.grant(device, req.user.id, dto.hours);
    }

    @Get(':id/support-access')
    @ApiOperation({ summary: 'Надані доступи підтримки (активний і попередні)' })
    @ApiResponse({ status: 200, description: 'До 20 останніх' })
    @ApiResponse({ status: 403, description: 'Не ваш пристрій' })
    async listSupport(
        @Param('id', ParseUUIDPipe) id: string,
        @Request() req: { user: User },
    ): Promise<DeviceSupportGrantDto[]> {
        const { device } = await this.access.require(req.user, id, DeviceAction.MANAGE_SUPPORT_ACCESS);
        return this.support.list(device.id);
    }

    @Delete(':id/support-access')
    @HttpCode(204)
    @ApiOperation({ summary: 'Забрати доступ підтримки достроково' })
    @ApiResponse({ status: 204, description: 'Доступ скасовано (або його й не було)' })
    @ApiResponse({ status: 403, description: 'Не ваш пристрій' })
    async revokeSupport(@Param('id', ParseUUIDPipe) id: string, @Request() req: { user: User }): Promise<void> {
        const { device } = await this.access.require(req.user, id, DeviceAction.MANAGE_SUPPORT_ACCESS);
        await this.support.revokeAll(device.id);
    }

    @Get(':id/access-log')
    @ApiOperation({ summary: 'Журнал: хто з підтримки дивився координати пристрою за наданим доступом' })
    @ApiResponse({ status: 200, description: 'До 100 останніх записів (без координат)' })
    @ApiResponse({ status: 403, description: 'Не ваш пристрій' })
    async accessLog(
        @Param('id', ParseUUIDPipe) id: string,
        @Request() req: { user: User },
    ): Promise<DeviceAccessLogEntryDto[]> {
        const { device } = await this.access.require(req.user, id, DeviceAction.MANAGE_SUPPORT_ACCESS);
        return this.support.accessLog(device.id);
    }
}
