import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { GeoService } from './geo.service';
import { CreateGeofenceDto } from './dto/create-geofence.dto';

// All read endpoints are limited to participants (owner or caretaker) of the booking
// behind the session/segment; anyone else gets 403.
@ApiTags('geo')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('geo')
export class GeoController {
    constructor(private readonly geoService: GeoService) {}

    @Post('geofences')
    @ApiOperation({ summary: 'Create a geofence for a tracking session (owner only)' })
    @ApiResponse({ status: 201, description: 'Geofence created' })
    @ApiResponse({ status: 403, description: 'Not the session owner' })
    createGeofence(
        @CurrentUser('id') userId: string,
        @Body() dto: CreateGeofenceDto,
    ) {
        return this.geoService.createGeofence(userId, dto);
    }

    @Get('geofences/session/:sessionId')
    @ApiOperation({ summary: 'Get geofence for a tracking session' })
    @ApiResponse({ status: 200, description: 'Geofence or null' })
    @ApiResponse({ status: 403, description: 'Not a participant of this booking' })
    @ApiResponse({ status: 404, description: 'Session not found' })
    getGeofence(
        @Param('sessionId', ParseUUIDPipe) sessionId: string,
        @CurrentUser('id') userId: string,
    ) {
        return this.geoService.getGeofenceBySession(sessionId, userId);
    }

    @Delete('geofences/:id')
    @ApiOperation({ summary: 'Delete a geofence (owner only)' })
    @ApiResponse({ status: 200, description: 'Geofence deleted' })
    @ApiResponse({ status: 403, description: 'Not the session owner' })
    @ApiResponse({ status: 404, description: 'Geofence not found' })
    deleteGeofence(
        @Param('id', ParseUUIDPipe) id: string,
        @CurrentUser('id') userId: string,
    ) {
        return this.geoService.deleteGeofence(id, userId);
    }

    @Get('stats/walk/:segmentId')
    @ApiOperation({ summary: 'Get statistics for a single walk segment' })
    @ApiResponse({ status: 200, description: 'Distance, duration, speed stats' })
    @ApiResponse({ status: 403, description: 'Not a participant of this booking' })
    @ApiResponse({ status: 404, description: 'Segment not found' })
    getWalkStats(
        @Param('segmentId', ParseUUIDPipe) segmentId: string,
        @CurrentUser('id') userId: string,
    ) {
        return this.geoService.getWalkStats(segmentId, userId);
    }

    @Get('stats/session/:sessionId')
    @ApiOperation({ summary: 'Get aggregated session statistics' })
    @ApiResponse({ status: 200, description: 'Total walks, distance, duration' })
    @ApiResponse({ status: 403, description: 'Not a participant of this booking' })
    @ApiResponse({ status: 404, description: 'Session not found' })
    getSessionStats(
        @Param('sessionId', ParseUUIDPipe) sessionId: string,
        @CurrentUser('id') userId: string,
    ) {
        return this.geoService.getSessionStats(sessionId, userId);
    }

    @Get('route/:segmentId')
    @ApiOperation({ summary: 'Get walk route as GeoJSON (for Leaflet)' })
    @ApiResponse({ status: 200, description: 'GeoJSON LineString' })
    @ApiResponse({ status: 403, description: 'Not a participant of this booking' })
    @ApiResponse({ status: 404, description: 'Segment not found' })
    getRouteGeoJSON(
        @Param('segmentId', ParseUUIDPipe) segmentId: string,
        @CurrentUser('id') userId: string,
    ) {
        return this.geoService.getRouteGeoJSON(segmentId, userId);
    }

    @Get('stats/deviation/:segmentId')
    @ApiOperation({ summary: 'Get maximum deviation from geofence center for a walk segment' })
    @ApiQuery({ name: 'geofenceId', required: true, description: 'Geofence ID of the same session' })
    @ApiResponse({ status: 200, description: 'Max deviation in meters' })
    @ApiResponse({ status: 403, description: 'Not a participant of this booking' })
    @ApiResponse({ status: 404, description: 'Segment or geofence not found' })
    getMaxDeviation(
        @Param('segmentId', ParseUUIDPipe) segmentId: string,
        @Query('geofenceId', ParseUUIDPipe) geofenceId: string,
        @CurrentUser('id') userId: string,
    ) {
        return this.geoService.getMaxDeviation(segmentId, geofenceId, userId);
    }
}
