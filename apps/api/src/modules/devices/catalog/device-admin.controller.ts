import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { DeviceClaimCodeDto, PlatformRole } from '@pet-care/shared';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { PlatformRolesGuard } from '../../auth/guards/platform-roles.guard';
import { StaffAuthGuard } from '../../auth/guards/staff-auth.guard';
import { PlatformRoles } from '../../auth/decorators/platform-roles.decorator';
import { Device } from '../entities/device.entity';
import { DeviceModel } from '../entities/device-model.entity';
import { CreateDeviceModelDto, CreateFreeDeviceDto, TransferDeviceDto, UpdateDeviceModelDto } from '../dto/device-access.dto';
import { DeviceCatalogService } from './device-catalog.service';

/**
 * Platform administration of devices ([K2], admin panel [L]). Never returns coordinates: status
 * and grant-gated coordinates of a device are under /admin/fleet (AdminDevicesController).
 */
@ApiTags('devices-admin')
@Controller('admin')
// Staff accounts only ([L]): a member token is refused by the staff strategy.
@UseGuards(StaffAuthGuard, PlatformRolesGuard)
@ApiBearerAuth()
export class DeviceAdminController {
    constructor(
        private readonly catalog: DeviceCatalogService,
        @InjectRepository(Device) private readonly devices: Repository<Device>,
    ) {}

    @Get('devices')
    @PlatformRoles(PlatformRole.ADMIN, PlatformRole.SUPPORT)
    @ApiOperation({ summary: 'Усі пристрої (без координат): власник, тварина, модель; free=true — лише вільні' })
    @ApiQuery({ name: 'free', required: false, type: Boolean })
    @ApiResponse({ status: 200, description: 'Список пристроїв' })
    @ApiResponse({ status: 403, description: 'Лише для адміністрації платформи' })
    listDevices(@Query('free') free?: string): Promise<Device[]> {
        const onlyFree = free === 'true' || free === '1';
        return this.devices.find({
            where: onlyFree ? { userId: IsNull() } : {},
            order: { createdAt: 'DESC' },
            take: 500,
        });
    }

    @Post('devices')
    @PlatformRoles(PlatformRole.ADMIN)
    @ApiOperation({ summary: 'Додати налаштований пристрій у каталог як вільний; код для коробки показується один раз' })
    @ApiResponse({ status: 201, description: 'Пристрій і одноразовий код' })
    @ApiResponse({ status: 403, description: 'Лише адміністратор' })
    @ApiResponse({ status: 409, description: 'Такий ідентифікатор уже є' })
    async createFree(@Body() dto: CreateFreeDeviceDto): Promise<DeviceClaimCodeDto & { device: Device }> {
        const { device, claimCode } = await this.catalog.createFreeDevice(dto);
        return { deviceId: device.id, claimCode, device };
    }

    @Post('devices/:id/claim-code')
    @PlatformRoles(PlatformRole.ADMIN)
    @ApiOperation({ summary: 'Новий код для вільного пристрою (старий перестає діяти)' })
    @ApiResponse({ status: 201, description: 'Новий одноразовий код' })
    @ApiResponse({ status: 409, description: 'Пристрій уже має власника' })
    regenerate(@Param('id', ParseUUIDPipe) id: string): Promise<DeviceClaimCodeDto> {
        return this.catalog.regenerateClaimCode(id);
    }

    @Post('devices/:id/transfer')
    @PlatformRoles(PlatformRole.ADMIN)
    @ApiOperation({ summary: 'Передати пристрій іншому акаунту (напр. дослідницькі пристрої → справжній акаунт, OI-068)' })
    @ApiResponse({ status: 201, description: 'Новий власник' })
    @ApiResponse({ status: 404, description: 'Пристрій або користувача не знайдено' })
    transfer(@Param('id', ParseUUIDPipe) id: string, @Body() dto: TransferDeviceDto): Promise<Device> {
        return this.catalog.transfer(id, dto.email, { keepHistory: dto.keepHistory });
    }

    @Get('device-models')
    @PlatformRoles(PlatformRole.ADMIN, PlatformRole.SUPPORT)
    @ApiOperation({ summary: 'Каталог моделей, разом із непідтримуваними; deviceCount — скільки пристроїв її використовують' })
    @ApiResponse({ status: 200, description: 'Моделі' })
    listModels(): Promise<Array<DeviceModel & { deviceCount: number }>> {
        return this.catalog.listModelsWithUsage();
    }

    @Post('device-models')
    @PlatformRoles(PlatformRole.ADMIN)
    @ApiOperation({ summary: 'Додати підтримувану модель' })
    @ApiResponse({ status: 201, description: 'Модель додано' })
    @ApiResponse({ status: 409, description: 'Така назва вже є' })
    createModel(@Body() dto: CreateDeviceModelDto): Promise<DeviceModel> {
        return this.catalog.createModel(dto);
    }

    @Patch('device-models/:id')
    @PlatformRoles(PlatformRole.ADMIN)
    @ApiOperation({ summary: 'Змінити модель: назву, «підтримується»; тип і протокол — лише поки її не використовує жоден пристрій' })
    @ApiResponse({ status: 200, description: 'Модель оновлено' })
    @ApiResponse({ status: 404, description: 'Модель не знайдено' })
    @ApiResponse({ status: 409, description: 'Така назва вже є, або модель використовують пристрої (тип/протокол)' })
    updateModel(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateDeviceModelDto): Promise<DeviceModel> {
        return this.catalog.updateModel(id, dto);
    }

    @Delete('device-models/:id')
    @HttpCode(204)
    @PlatformRoles(PlatformRole.ADMIN)
    @ApiOperation({ summary: 'Видалити модель, яку не використовує жоден пристрій' })
    @ApiResponse({ status: 204, description: 'Модель видалено' })
    @ApiResponse({ status: 404, description: 'Модель не знайдено' })
    @ApiResponse({ status: 409, description: 'Модель використовують пристрої — позначте її як непідтримувану' })
    deleteModel(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
        return this.catalog.deleteModel(id);
    }
}

/** Supported models for the "add a tracker" form (any signed-in user). */
@ApiTags('devices')
@Controller('device-models')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class DeviceModelsController {
    constructor(private readonly catalog: DeviceCatalogService) {}

    @Get()
    @ApiOperation({ summary: 'Підтримувані моделі пристроїв' })
    @ApiResponse({ status: 200, description: 'Активні моделі каталогу' })
    list(): Promise<DeviceModel[]> {
        return this.catalog.listModels(false);
    }
}
