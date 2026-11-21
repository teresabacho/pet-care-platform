import { Controller, Get, Param, ParseUUIDPipe, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { WalkTrackerCommandDto } from '@pet-care/shared';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { User } from '../../auth/entities/user.entity';
import { TrackingAccessService } from '../../tracking/access/tracking-access.service';
import { WalkTrackerCommandsService } from './walk-tracker-commands.service';

/** OI-192: state of the commands «Почати / Завершити прогулянку» sent to the pet's tracker. */
@ApiTags('tracking')
@Controller('tracking')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class WalkTrackerController {
    constructor(
        private readonly access: TrackingAccessService,
        private readonly walkTracker: WalkTrackerCommandsService,
    ) {}

    @Get('walk-segments/:segmentId/tracker-commands')
    @ApiOperation({ summary: 'Автоматичні команди трекеру тварини для цієї прогулянки та їхній стан (без координат)' })
    @ApiResponse({ status: 200, description: 'Команди, новіші першими; лише трекери, стан яких вам видно' })
    @ApiResponse({ status: 403, description: 'Ви не є учасником букінгу' })
    @ApiResponse({ status: 404, description: 'Прогулянку не знайдено' })
    async list(
        @Param('segmentId', ParseUUIDPipe) segmentId: string,
        @Request() req: { user: User },
    ): Promise<WalkTrackerCommandDto[]> {
        await this.access.assertSegmentParticipant(segmentId, req.user.id);
        return this.walkTracker.listForSegment(segmentId, req.user);
    }
}
