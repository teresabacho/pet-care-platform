import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { User } from '../auth/entities/user.entity';
import { DevicesService } from './devices.service';
import { CreateDeviceDto } from './dto/create-device.dto';
import { UpdateDeviceDto } from './dto/update-device.dto';
import { Device } from './entities/device.entity';

@ApiTags('devices')
@Controller('devices')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class DevicesController {
    constructor(private readonly devices: DevicesService) {}

    @Post()
    @ApiOperation({ summary: 'Зареєструвати GPS-пристрій (трекер тварини або телефон доглядальника)' })
    @ApiResponse({ status: 201, description: 'Пристрій створено' })
    @ApiResponse({ status: 403, description: 'Чужа тварина, або телефон реєструє не доглядальник' })
    @ApiResponse({ status: 409, description: 'Пристрій з таким externalId уже існує' })
    create(@Request() req: { user: User }, @Body() dto: CreateDeviceDto): Promise<Device> {
        return this.devices.create(req.user.id, dto);
    }

    @Get()
    @ApiOperation({ summary: 'Мої пристрої' })
    findMine(@Request() req: { user: User }): Promise<Device[]> {
        return this.devices.findMine(req.user.id);
    }

    @Get(':id')
    @ApiOperation({ summary: 'Пристрій за id (лише власний)' })
    @ApiResponse({ status: 403, description: 'Не ваш пристрій' })
    @ApiResponse({ status: 404, description: 'Пристрій не знайдено' })
    findOne(@Param('id', ParseUUIDPipe) id: string, @Request() req: { user: User }): Promise<Device> {
        return this.devices.findMineById(id, req.user.id);
    }

    @Patch(':id')
    @ApiOperation({ summary: 'Оновити пристрій' })
    @ApiResponse({ status: 403, description: 'Не ваш пристрій' })
    update(
        @Param('id', ParseUUIDPipe) id: string,
        @Request() req: { user: User },
        @Body() dto: UpdateDeviceDto,
    ): Promise<Device> {
        return this.devices.update(id, req.user.id, dto);
    }

    @Delete(':id')
    @HttpCode(204)
    @ApiOperation({ summary: 'Видалити пристрій (разом із його сирими точками)' })
    @ApiResponse({ status: 403, description: 'Не ваш пристрій' })
    remove(@Param('id', ParseUUIDPipe) id: string, @Request() req: { user: User }): Promise<void> {
        return this.devices.remove(id, req.user.id);
    }
}
