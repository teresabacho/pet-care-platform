import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { DeviceAccessRelation, DeviceClaimCodeDto, PetTrackerResponse, SharedDeviceDto } from '@pet-care/shared';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { User } from '../auth/entities/user.entity';
import { DevicesService } from './devices.service';
import { CreateDeviceDto } from './dto/create-device.dto';
import { UpdateDeviceDto } from './dto/update-device.dto';
import { ClaimDeviceDto } from './dto/claim-device.dto';
import { Device } from './entities/device.entity';
import { DeviceAccessService } from './access/device-access.service';
import { DeviceAction } from './access/device-access.policy';
import { toSharedDevice } from './access/shared-device';
import { DeviceCatalogService } from './catalog/device-catalog.service';

/**
 * Device registry. Access to a single device always goes through DeviceAccessService
 * (owner / caretaker during a booking / booking owner during a walk / staff).
 */
@ApiTags('devices')
@Controller('devices')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class DevicesController {
    constructor(
        private readonly devices: DevicesService,
        private readonly access: DeviceAccessService,
        private readonly catalog: DeviceCatalogService,
    ) {}

    @Post()
    @ApiOperation({
        summary: 'Зареєструвати свій телефон (доглядальник). Трекер — лише через POST /devices/claim',
    })
    @ApiResponse({ status: 201, description: 'Пристрій створено' })
    @ApiResponse({ status: 403, description: 'Трекер напряму, чужа тварина, або телефон реєструє не доглядальник' })
    @ApiResponse({ status: 409, description: 'Пристрій з таким externalId уже існує' })
    create(@Request() req: { user: User }, @Body() dto: CreateDeviceDto): Promise<Device> {
        // Research trackers are added by staff in the admin panel ([L]); members claim trackers.
        return this.devices.create(req.user.id, dto, { allowTracker: false });
    }

    @Post('claim')
    @ApiOperation({ summary: 'Додати трекер за номером з наклейки та кодом з коробки' })
    @ApiResponse({ status: 201, description: 'Трекер тепер ваш і прив’язаний до тварини' })
    @ApiResponse({ status: 400, description: 'Невірний номер або код (однакова відповідь для всіх випадків)' })
    @ApiResponse({ status: 403, description: 'Це не ваша тварина' })
    @ApiResponse({ status: 429, description: 'Забагато невдалих спроб' })
    async claim(@Request() req: { user: User }, @Body() dto: ClaimDeviceDto): Promise<Device> {
        const device = await this.catalog.claim(req.user.id, dto);
        return (await this.devices.withPets([device]))[0];
    }

    @Get()
    @ApiOperation({ summary: 'Мої пристрої' })
    @ApiResponse({ status: 200, description: 'Пристрої, власником яких ви є' })
    findMine(@Request() req: { user: User }): Promise<Device[]> {
        return this.devices.findMine(req.user.id);
    }

    @Get('shared')
    @ApiOperation({
        summary: 'Чужі пристрої, доступні зараз: трекер тварини під час замовлення (ситер), телефон ситера під час прогулянки (власник)',
    })
    @ApiResponse({ status: 200, description: 'Список із маскованим ідентифікатором і переліком дозволів' })
    async findShared(@Request() req: { user: User }): Promise<SharedDeviceDto[]> {
        const shared = await this.access.listShared(req.user);
        await this.devices.withPets(shared.map((a) => a.device));
        return shared.map(toSharedDevice);
    }

    @Get('by-pet/:petId')
    @ApiOperation({
        summary: 'Трекер на тварині: лише для власника тварини і доглядальника активного замовлення з нею',
    })
    @ApiResponse({ status: 200, description: '{ tracker } або { tracker: null }, якщо трекера немає чи він вам недоступний' })
    trackerForPet(
        @Param('petId', ParseUUIDPipe) petId: string,
        @Request() req: { user: User },
    ): Promise<PetTrackerResponse> {
        return this.devices.trackerForPet(req.user, petId);
    }

    @Get(':id')
    @ApiOperation({ summary: 'Пристрій за id: власник бачить повністю, інші (за правилами доступу) — з маскованим номером' })
    @ApiResponse({ status: 200, description: 'Пристрій' })
    @ApiResponse({ status: 403, description: 'Немає доступу до пристрою' })
    @ApiResponse({ status: 404, description: 'Пристрій не знайдено' })
    async findOne(
        @Param('id', ParseUUIDPipe) id: string,
        @Request() req: { user: User },
    ): Promise<Device | SharedDeviceDto> {
        const access = await this.access.require(req.user, id, DeviceAction.VIEW);
        await this.devices.withPets([access.device]);
        return access.relation === DeviceAccessRelation.OWNER ? access.device : toSharedDevice(access);
    }

    @Patch(':id')
    @ApiOperation({ summary: 'Оновити пристрій (лише власник)' })
    @ApiResponse({ status: 200, description: 'Пристрій оновлено' })
    @ApiResponse({ status: 400, description: 'Телефон не прив’язується до тварини; трекер без тварини' })
    @ApiResponse({ status: 403, description: 'Не ваш пристрій або не ваша тварина' })
    @ApiResponse({ status: 409, description: 'Зараз триває прогулянка з цією твариною' })
    async update(
        @Param('id', ParseUUIDPipe) id: string,
        @Request() req: { user: User },
        @Body() dto: UpdateDeviceDto,
    ): Promise<Device> {
        const { device } = await this.access.require(req.user, id, DeviceAction.MANAGE);
        return this.devices.update(device, req.user.id, dto);
    }

    @Post(':id/release')
    @HttpCode(200)
    @ApiOperation({
        summary: 'Відв’язати трекер (продали / віддали): він знову вільний, новий код показується один раз',
    })
    @ApiResponse({ status: 200, description: 'Новий одноразовий код для наступного власника' })
    @ApiResponse({ status: 400, description: 'Телефон не відв’язується — його видаляють' })
    @ApiResponse({ status: 403, description: 'Не ваш пристрій' })
    async release(@Param('id', ParseUUIDPipe) id: string, @Request() req: { user: User }): Promise<DeviceClaimCodeDto> {
        const { device } = await this.access.require(req.user, id, DeviceAction.MANAGE);
        return this.catalog.release(device);
    }

    @Delete(':id')
    @HttpCode(204)
    @ApiOperation({ summary: 'Видалити пристрій разом із його сирими точками (трекер з каталогу — лише відв’язати)' })
    @ApiResponse({ status: 204, description: 'Видалено' })
    @ApiResponse({ status: 400, description: 'Трекер з каталогу: використайте release' })
    @ApiResponse({ status: 403, description: 'Не ваш пристрій' })
    async remove(@Param('id', ParseUUIDPipe) id: string, @Request() req: { user: User }): Promise<void> {
        const { device } = await this.access.require(req.user, id, DeviceAction.MANAGE);
        await this.devices.remove(device);
    }
}
