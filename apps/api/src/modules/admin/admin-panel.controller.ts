import {
    BadRequestException,
    Body,
    Controller,
    Get,
    HttpCode,
    Param,
    ParseUUIDPipe,
    Post,
    Query,
    Request,
    Res,
    UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProduces, ApiResponse, ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { Response } from 'express';
import {
    AdminCommandPresetDto,
    AdminDeviceDto,
    AdminDeviceScope,
    AdminPositionsPageDto,
    AdminUserDetailDto,
    AdminUserListItemDto,
    DeviceCommandDto,
    DeviceEventDto,
    DeviceTrackDto,
    Paged,
    PlatformRole,
} from '@pet-care/shared';
import { User } from '../auth/entities/user.entity';
import { StaffAuthGuard } from '../auth/guards/staff-auth.guard';
import { PlatformRolesGuard } from '../auth/guards/platform-roles.guard';
import { PlatformRoles } from '../auth/decorators/platform-roles.decorator';
import { Device } from '../devices/entities/device.entity';
import { DeviceAccessService } from '../devices/access/device-access.service';
import { DeviceAction } from '../devices/access/device-access.policy';
import { ADMIN_RANGE_MAX_MS, DeviceTrackService } from '../devices/access/device-track.service';
import { DeviceEventsService } from '../devices/events/device-events.service';
import { CreateDeviceCommandDto } from '../devices/dto/create-device-command.dto';
import {
    AdminDevicesQueryDto,
    AdminEventsQueryDto,
    AdminPositionsQueryDto,
    AdminRangeQueryDto,
    AdminTrackQueryDto,
    AdminUsersQueryDto,
    CreateAdminDeviceDto,
    MarkEventsReadDto,
} from './dto/admin.dto';
import { AdminDevicesService } from './admin-devices.service';
import { AdminUsersService } from './admin-users.service';

function checkRange(q: AdminRangeQueryDto): void {
    if (q.to <= q.from) throw new BadRequestException('Кінець проміжку має бути пізніше за початок');
    if (q.to.getTime() - q.from.getTime() > ADMIN_RANGE_MAX_MS) {
        throw new BadRequestException('Проміжок не може бути довшим за 92 доби');
    }
}

/**
 * Admin panel ([L]): fleet (own devices like Traccar, others' without coordinates), events,
 * commands, users. Staff accounts only; every device read goes through DeviceAccessService,
 * every coordinate read through DeviceTrackService (audited under an owner grant).
 */
@ApiTags('admin')
@Controller('admin')
@UseGuards(StaffAuthGuard, PlatformRolesGuard)
@ApiBearerAuth()
export class AdminPanelController {
    constructor(
        private readonly fleet: AdminDevicesService,
        private readonly users: AdminUsersService,
        private readonly access: DeviceAccessService,
        private readonly track: DeviceTrackService,
        private readonly events: DeviceEventsService,
        @InjectRepository(Device) private readonly devices: Repository<Device>,
    ) {}

    // ── Fleet ──────────────────────────────────────────────────────────

    @Get('fleet')
    @ApiOperation({ summary: 'Пристрої: own — свої (зі статусом і останньою точкою), others — чужі (статус без координат)' })
    @ApiResponse({ status: 200, description: 'Список' })
    @ApiResponse({ status: 403, description: 'Лише для адміністрації' })
    list(@Request() req: { user: User }, @Query() q: AdminDevicesQueryDto): Promise<AdminDeviceDto[]> {
        return this.fleet.list(req.user, q.scope ?? AdminDeviceScope.OWN);
    }

    @Post('fleet')
    @PlatformRoles(PlatformRole.ADMIN)
    @ApiOperation({ summary: 'Додати свій дослідницький / тестовий пристрій (без тварини)' })
    @ApiResponse({ status: 201, description: 'Пристрій додано' })
    @ApiResponse({ status: 409, description: 'Такий ідентифікатор уже є' })
    add(@Request() req: { user: User }, @Body() dto: CreateAdminDeviceDto): Promise<AdminDeviceDto> {
        return this.fleet.addOwn(req.user, dto);
    }

    @Get('fleet/:id')
    @ApiOperation({ summary: 'Пристрій: статус; остання точка — лише якщо можна бачити координати' })
    @ApiResponse({ status: 200, description: 'Пристрій' })
    @ApiResponse({ status: 404, description: 'Не знайдено' })
    get(@Request() req: { user: User }, @Param('id', ParseUUIDPipe) id: string): Promise<AdminDeviceDto> {
        return this.fleet.get(req.user, id);
    }

    @Get('fleet/:id/track')
    @ApiOperation({ summary: 'Маршрут за довільний період (до 92 діб); великий — проріджується' })
    @ApiResponse({ status: 200, description: 'Точки' })
    @ApiResponse({ status: 403, description: 'Координати чужого пристрою — лише з дозволу власника' })
    async getTrack(
        @Request() req: { user: User },
        @Param('id', ParseUUIDPipe) id: string,
        @Query() q: AdminTrackQueryDto,
    ): Promise<DeviceTrackDto> {
        checkRange(q);
        const access = await this.access.require(req.user, id, DeviceAction.VIEW_POSITIONS);
        return this.track.getTrack(access, req.user, q.from, q.to, q.maxPoints ?? 5000);
    }

    @Get('fleet/:id/positions')
    @ApiOperation({ summary: 'Таблиця точок за період: час, швидкість, батарея, GPS так/ні (сторінками)' })
    @ApiResponse({ status: 200, description: 'Сторінка точок' })
    @ApiResponse({ status: 403, description: 'Немає доступу до координат' })
    async positions(
        @Request() req: { user: User },
        @Param('id', ParseUUIDPipe) id: string,
        @Query() q: AdminPositionsQueryDto,
    ): Promise<AdminPositionsPageDto> {
        checkRange(q);
        const access = await this.access.require(req.user, id, DeviceAction.VIEW_POSITIONS);
        return this.track.getPositionsPage(access, req.user, q.from, q.to, q.page ?? 1, q.pageSize ?? 50);
    }

    @Get('fleet/:id/positions.csv')
    @ApiProduces('text/csv')
    @ApiOperation({ summary: 'Експорт точок за період у CSV (потоком)' })
    @ApiResponse({ status: 200, description: 'CSV' })
    @ApiResponse({ status: 403, description: 'Немає доступу до координат' })
    async exportCsv(
        @Request() req: { user: User },
        @Param('id', ParseUUIDPipe) id: string,
        @Query() q: AdminRangeQueryDto,
        @Res() res: Response,
    ): Promise<void> {
        checkRange(q);
        const access = await this.access.require(req.user, id, DeviceAction.VIEW_POSITIONS);
        const safeName = access.device.name.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 40) || 'device';
        const day = (d: Date) => d.toISOString().slice(0, 10);
        res.status(200);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}_${day(q.from)}_${day(q.to)}.csv"`);
        res.setHeader('Cache-Control', 'no-store');
        await this.track.exportCsv(access, req.user, q.from, q.to, (chunk) =>
            res.write(chunk) ? Promise.resolve() : new Promise<void>((resolve) => res.once('drain', () => resolve())),
        );
        res.end();
    }

    @Get('fleet/:id/command-presets')
    @ApiOperation({ summary: 'Збережені команди протоколу пристрою (Start/Stop walk, Walk 60 min)' })
    @ApiResponse({ status: 200, description: 'Тип і текст' })
    async presets(@Request() req: { user: User }, @Param('id', ParseUUIDPipe) id: string): Promise<AdminCommandPresetDto[]> {
        const { device } = await this.access.require(req.user, id, DeviceAction.VIEW_STATUS);
        return this.fleet.presets(device);
    }

    @Get('fleet/:id/commands')
    @ApiOperation({ summary: 'Останні команди та їхній стан' })
    @ApiResponse({ status: 200, description: 'До 20 команд' })
    commands(@Request() req: { user: User }, @Param('id', ParseUUIDPipe) id: string): Promise<DeviceCommandDto[]> {
        return this.fleet.listCommands(req.user, id);
    }

    @Post('fleet/:id/commands')
    @ApiOperation({ summary: 'Надіслати збережену або довільну команду (Custom Command, ASCII до 100 символів)' })
    @ApiResponse({ status: 201, description: 'У черзі або надіслано' })
    @ApiResponse({ status: 400, description: 'Пристрій не приймає команд або текст некоректний' })
    @ApiResponse({ status: 403, description: 'Немає права' })
    send(
        @Request() req: { user: User },
        @Param('id', ParseUUIDPipe) id: string,
        @Body() dto: CreateDeviceCommandDto,
    ): Promise<DeviceCommandDto> {
        return this.fleet.sendCommand(req.user, id, dto.type, dto.text);
    }

    // ── Events ─────────────────────────────────────────────────────────

    @Get('events')
    @ApiOperation({ summary: 'Події пристроїв: own — моїх, all — усіх (без координат)' })
    @ApiResponse({ status: 200, description: 'Події, новіші першими' })
    async listEvents(@Request() req: { user: User }, @Query() q: AdminEventsQueryDto): Promise<DeviceEventDto[]> {
        let deviceIds = await this.scopeDeviceIds(req.user, q.scope ?? 'own');
        if (q.deviceId) {
            await this.access.require(req.user, q.deviceId, DeviceAction.VIEW_STATUS);
            deviceIds = deviceIds ? deviceIds.filter((d) => d === q.deviceId) : [q.deviceId];
        }
        return this.events.list(req.user.id, { deviceIds, unreadOnly: q.unreadOnly, limit: q.limit });
    }

    @Get('events/unread-count')
    @ApiOperation({ summary: 'Кількість непрочитаних подій моїх пристроїв' })
    @ApiResponse({ status: 200, description: '{ count }' })
    async unreadCount(@Request() req: { user: User }): Promise<{ count: number }> {
        const ids = (await this.scopeDeviceIds(req.user, 'own')) ?? [];
        const per = await this.events.unreadByDevice(req.user.id, ids);
        return { count: [...per.values()].reduce((a, b) => a + b, 0) };
    }

    @Post('events/read')
    @HttpCode(200)
    @ApiOperation({ summary: 'Позначити події прочитаними (ids або всі в scope)' })
    @ApiResponse({ status: 200, description: '{ marked }' })
    async markRead(@Request() req: { user: User }, @Body() dto: MarkEventsReadDto): Promise<{ marked: number }> {
        const deviceIds = await this.scopeDeviceIds(req.user, dto.scope ?? (dto.ids ? 'all' : 'own'));
        const marked = await this.events.markRead(req.user.id, dto.ids ?? 'all', deviceIds);
        return { marked };
    }

    // ── Users ──────────────────────────────────────────────────────────

    @Get('users')
    @PlatformRoles(PlatformRole.ADMIN)
    @ApiOperation({ summary: 'Користувачі: роль, дата, кількість пристроїв і замовлень' })
    @ApiResponse({ status: 200, description: 'Сторінка' })
    listUsers(@Query() q: AdminUsersQueryDto): Promise<Paged<AdminUserListItemDto>> {
        return this.users.list(q.search, q.page ?? 1, q.pageSize ?? 25);
    }

    @Get('users/:id')
    @PlatformRoles(PlatformRole.ADMIN)
    @ApiOperation({ summary: 'Картка користувача' })
    @ApiResponse({ status: 200, description: 'Користувач' })
    @ApiResponse({ status: 404, description: 'Не знайдено' })
    getUser(@Param('id', ParseUUIDPipe) id: string): Promise<AdminUserDetailDto> {
        return this.users.get(id);
    }

    /** own → ids of the account's devices; all → null (every device; staff see every status). */
    private async scopeDeviceIds(user: User, scope: 'own' | 'all'): Promise<string[] | null> {
        if (scope === 'all') return null;
        const own = await this.devices.find({ where: { userId: user.id }, select: { id: true } });
        return own.map((d) => d.id);
    }
}
