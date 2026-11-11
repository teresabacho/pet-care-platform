import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { GeocodeSearchQueryDto, ReverseGeocodeQueryDto } from './dto/geocoding-query.dto';
import { GeocodingService } from './geocoding.service';

/** Authenticated only: the public Nominatim quota is shared by the whole app. */
@ApiTags('geocoding')
@Controller('geocoding')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class GeocodingController {
    constructor(private readonly geocodingService: GeocodingService) {}

    @Get('search')
    @ApiOperation({ summary: 'Адреса → точки на карті (до 5 варіантів)' })
    @ApiResponse({ status: 200, description: 'Список { address, latitude, longitude }' })
    @ApiResponse({ status: 400, description: 'Запит коротший за 3 символи' })
    @ApiResponse({ status: 503, description: 'Геокодер недоступний' })
    search(@Query() query: GeocodeSearchQueryDto) {
        return this.geocodingService.search(query.q);
    }

    @Get('reverse')
    @ApiOperation({ summary: 'Точка на карті → адреса' })
    @ApiResponse({ status: 200, description: '{ address, latitude, longitude }' })
    @ApiResponse({ status: 404, description: 'Адресу не знайдено' })
    @ApiResponse({ status: 503, description: 'Геокодер недоступний' })
    reverse(@Query() query: ReverseGeocodeQueryDto) {
        return this.geocodingService.reverse(query.lat, query.lng);
    }
}
