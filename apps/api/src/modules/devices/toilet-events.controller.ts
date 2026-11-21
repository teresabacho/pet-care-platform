import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { SegmentStopsDto, ToiletEventDto } from '@pet-care/shared';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { User } from '../auth/entities/user.entity';
import { TrackingAccessService } from '../tracking/access/tracking-access.service';
import { ToiletEventsService } from './toilet-events.service';
import { DeviceAccessService } from './access/device-access.service';
import { DeviceAction } from './access/device-access.policy';
import { CreateToiletEventDto } from './dto/create-toilet-event.dto';
import { ToiletFromStopDto } from './dto/toilet-from-stop.dto';
import { SegmentStopsService } from './analysis/segment-stops.service';

@ApiTags('toilet-events')
@Controller()
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class ToiletEventsController {
    constructor(
        private readonly toilets: ToiletEventsService,
        private readonly access: TrackingAccessService,
        private readonly deviceAccess: DeviceAccessService,
        private readonly segmentStops: SegmentStopsService,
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

    @Get('tracking/segments/:segmentId/toilet-events')
    @ApiOperation({ summary: '«Туалетні» події однієї прогулянки, від її початку (власник або доглядальник)' })
    @ApiResponse({ status: 200, description: 'Список подій цієї прогулянки' })
    @ApiResponse({ status: 403, description: 'Ви не є учасником букінгу' })
    @ApiResponse({ status: 404, description: 'Прогулянку не знайдено' })
    async listForSegment(
        @Param('segmentId', ParseUUIDPipe) segmentId: string,
        @Request() req: { user: User },
    ): Promise<ToiletEventDto[]> {
        const segment = await this.access.assertSegmentParticipant(segmentId, req.user.id);
        return this.toilets.listForSegment(segment);
    }

    @Get('tracking/segments/:segmentId/stops')
    @ApiOperation({
        summary:
            'Зупинки завершеної прогулянки (≥ 30 с у радіусі 10 м) і її «туалети»; ситер може позначити туалет на зупинці впродовж 24 год',
    })
    @ApiResponse({ status: 200, description: 'Трек частинами, зупинки, туалети; canMark — чи може ситер позначати' })
    @ApiResponse({ status: 403, description: 'Ви не є учасником букінгу' })
    @ApiResponse({ status: 404, description: 'Прогулянку не знайдено' })
    async listSegmentStops(
        @Param('segmentId', ParseUUIDPipe) segmentId: string,
        @Request() req: { user: User },
    ): Promise<SegmentStopsDto> {
        return this.segmentStops.getStops(segmentId, req.user.id);
    }

    @Post('tracking/segments/:segmentId/toilet-events/from-stop')
    @ApiOperation({ summary: 'Позначити «туалет» на зупинці після прогулянки (лише ситер букінгу, до 24 год)' })
    @ApiResponse({ status: 201, description: 'Подію збережено (source = STOP, час і місце зупинки)' })
    @ApiResponse({ status: 400, description: 'Прогулянка ще триває або некоректний час' })
    @ApiResponse({ status: 403, description: 'Не ситер цього букінгу або минуло 24 год' })
    @ApiResponse({ status: 404, description: 'Прогулянку або зупинку не знайдено' })
    @ApiResponse({ status: 409, description: 'На зупинці туалет уже позначено' })
    async markStop(
        @Param('segmentId', ParseUUIDPipe) segmentId: string,
        @Request() req: { user: User },
        @Body() dto: ToiletFromStopDto,
    ): Promise<ToiletEventDto> {
        return this.segmentStops.markStop(segmentId, req.user.id, dto.stopStartTime);
    }

    @Delete('tracking/segments/:segmentId/toilet-events/:eventId')
    @HttpCode(204)
    @ApiOperation({ summary: 'Скасувати свою позначку «туалет» на зупинці (лише source = STOP, до 24 год)' })
    @ApiResponse({ status: 204, description: 'Позначку видалено' })
    @ApiResponse({ status: 403, description: 'Не ситер, не своя / не STOP позначка, або минуло 24 год' })
    @ApiResponse({ status: 404, description: 'Позначку не знайдено на цій прогулянці' })
    async undoStop(
        @Param('segmentId', ParseUUIDPipe) segmentId: string,
        @Param('eventId', ParseUUIDPipe) eventId: string,
        @Request() req: { user: User },
    ): Promise<void> {
        await this.segmentStops.undo(segmentId, eventId, req.user.id);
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
