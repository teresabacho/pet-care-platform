import {
    Controller, Get, Logger, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { TrackingService } from './tracking.service';
import { TrackingGateway } from './tracking.gateway';
import { GpsEmulatorService } from './emulator/gps-emulator.service';
import { User } from '../auth/entities/user.entity';
import { WalkTrackerCommandsService } from '../devices/control/walk-tracker-commands.service';

@ApiTags('tracking')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('tracking')
export class TrackingController {
    private readonly logger = new Logger(TrackingController.name);

    constructor(
        private readonly trackingService: TrackingService,
        private readonly trackingGateway: TrackingGateway,
        private readonly gpsEmulator: GpsEmulatorService,
        private readonly walkTracker: WalkTrackerCommandsService,
    ) {}

    @Post('sessions/:sessionId/walk-segments')
    @ApiOperation({ summary: 'Start a new walk segment (caretaker only)' })
    @ApiResponse({ status: 201, description: 'Walk segment created' })
    @ApiResponse({ status: 400, description: 'Session not active' })
    @ApiResponse({ status: 403, description: 'Not the caretaker of this booking' })
    @ApiResponse({ status: 404, description: 'Session not found' })
    @ApiResponse({ status: 409, description: 'Active segment already exists' })
    async startWalkSegment(
        @Param('sessionId', ParseUUIDPipe) sessionId: string,
        @CurrentUser() caretaker: User,
    ) {
        const segment = await this.trackingService.startWalkSegment(sessionId, caretaker.id);
        // Do not fail segment creation if the emit or the emulator fails.
        try {
            this.trackingGateway.emitWalkStarted(segment.sessionId, segment.id);
        } catch (err) {
            this.logger.warn(`emitWalkStarted failed: ${(err as Error).message}`);
        }
        try {
            this.gpsEmulator.start(segment.sessionId, segment.id);
        } catch (err) {
            this.logger.warn(`gpsEmulator.start failed: ${(err as Error).message}`);
        }
        // OI-192: walk mode on the pet's tracker. Never blocks the walk (the service logs and swallows).
        await this.walkTracker.onWalkStarted(segment.id, caretaker).catch((err: unknown) => {
            this.logger.warn(`auto START_WALK failed: ${(err as Error).message}`);
        });
        return segment;
    }

    @Patch('walk-segments/:segmentId/complete')
    @ApiOperation({ summary: 'Complete a walk segment (caretaker only)' })
    @ApiResponse({ status: 200, description: 'Segment completed with distance' })
    @ApiResponse({ status: 400, description: 'Segment already completed' })
    @ApiResponse({ status: 403, description: 'Not the caretaker of this booking' })
    @ApiResponse({ status: 404, description: 'Segment not found' })
    async completeWalkSegment(
        @Param('segmentId', ParseUUIDPipe) segmentId: string,
        @CurrentUser() caretaker: User,
    ) {
        const segment = await this.trackingService.completeWalkSegment(segmentId, caretaker.id);
        try {
            this.trackingGateway.emitWalkEnded(segment.sessionId, segment.id);
        } catch (err) {
            this.logger.warn(`emitWalkEnded failed: ${(err as Error).message}`);
        }
        try {
            this.gpsEmulator.stop(segment.sessionId);
        } catch (err) {
            this.logger.warn(`gpsEmulator.stop failed: ${(err as Error).message}`);
        }
        await this.walkTracker.onWalkEnded(segment.id, caretaker).catch((err: unknown) => {
            this.logger.warn(`auto STOP_WALK failed: ${(err as Error).message}`);
        });
        return segment;
    }

    @Get('sessions/booking/:bookingId')
    @ApiOperation({ summary: 'Get tracking session with segments by booking ID (booking participants only)' })
    @ApiResponse({ status: 200, description: 'Session and walk segments' })
    @ApiResponse({ status: 403, description: 'Not a participant of this booking' })
    @ApiResponse({ status: 404, description: 'Session not found' })
    getSessionByBookingId(
        @Param('bookingId', ParseUUIDPipe) bookingId: string,
        @CurrentUser('id') userId: string,
    ) {
        return this.trackingService.getSessionByBookingId(bookingId, userId);
    }

    @Get('sessions/:sessionId/points')
    @ApiOperation({ summary: 'Get GPS track points for a session or specific segment (booking participants only)' })
    @ApiQuery({ name: 'segmentId', required: false, description: 'Filter by walk segment' })
    @ApiResponse({ status: 200, description: 'List of track points' })
    @ApiResponse({ status: 403, description: 'Not a participant of this booking' })
    @ApiResponse({ status: 404, description: 'Session not found' })
    getPoints(
        @Param('sessionId', ParseUUIDPipe) sessionId: string,
        @CurrentUser('id') userId: string,
        @Query('segmentId', new ParseUUIDPipe({ optional: true })) segmentId?: string,
    ) {
        return this.trackingService.getPoints(sessionId, userId, segmentId);
    }
}
