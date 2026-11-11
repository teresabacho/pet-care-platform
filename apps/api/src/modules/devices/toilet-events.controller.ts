import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ToiletEventDto } from '@pet-care/shared';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { User } from '../auth/entities/user.entity';
import { TrackingAccessService } from '../tracking/access/tracking-access.service';
import { ToiletEventsService } from './toilet-events.service';
import { DeviceAccessService } from './access/device-access.service';
import { DeviceAction } from './access/device-access.policy';
import { CreateToiletEventDto } from './dto/create-toilet-event.dto';

@ApiTags('toilet-events')
@Controller()
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class ToiletEventsController {
    constructor(
        private readonly toilets: ToiletEventsService,
        private readonly access: TrackingAccessService,
        private readonly deviceAccess: DeviceAccessService,
    ) {}

    @Post('tracking/sessions/:sessionId/toilet-events')
    @ApiOperation({ summary: 'Позначити «туалет» під час прогулянки (лише доглядальник)' })
    @ApiResponse({ status: 201, description: 'Подію збережено' })
    @ApiResponse({ status: 400, description: 'Сесія не активна або неповні координати' })
    @ApiResponse({ status: 403, description: 'Ви не є доглядальником цього букінгу' })
    @ApiResponse({ status: 404, description: 'Сесію не знайдено' })
    async createForSession(
        @Param('sessionId', ParseUUIDPipe) sessionId: string,
        @Request() req: { user: User },
        @Body() dto: CreateToiletEventDto,
    ): Promise<ToiletEventDto> {
        const session = await this.access.assertSessionCaretaker(sessionId, req.user.id);
        return this.toilets.createForSession(session.id, session.status, req.user.id, dto);
    }

    @Get('tracking/sessions/:sessionId/toilet-events')
    @ApiOperation({ summary: '«Туалетні» події сесії (власник або доглядальник)' })
    @ApiResponse({ status: 200, description: 'Список подій' })
    @ApiResponse({ status: 403, description: 'Ви не є учасником букінгу' })
    async listForSession(
        @Param('sessionId', ParseUUIDPipe) sessionId: string,
        @Request() req: { user: User },
    ): Promise<ToiletEventDto[]> {
        await this.access.assertSessionParticipant(sessionId, req.user.id);
        return this.toilets.listForSession(sessionId);
    }

    @Get('devices/:id/toilet-events')
    @ApiOperation({ summary: '«Туалетні» події пристрою (імпортовані з нотаток)' })
    @ApiResponse({ status: 200, description: 'Список подій' })
    @ApiResponse({ status: 403, description: 'Не ваш пристрій' })
    async listForDevice(
        @Param('id', ParseUUIDPipe) id: string,
        @Request() req: { user: User },
    ): Promise<ToiletEventDto[]> {
        // Imported research notes with coordinates: owner only.
        await this.deviceAccess.require(req.user, id, DeviceAction.MANAGE);
        return this.toilets.listForDevice(id);
    }
}
