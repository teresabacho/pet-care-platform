import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { GeocodeSearchQueryDto, ReverseGeocodeQueryDto } from './dto/geocoding-query.dto';
import { GeocodingService } from './geocoding.service';

/**
 * Public: guests use it too (city picker on the home/search page, district labels on
 * caretaker cards). The public Nominatim quota is protected by the geocoder itself —
 * one request at a time with ≥ 1.1 s gap, plus a cache — not by authentication.
 */
@ApiTags('geocoding')
@Controller('geocoding')
export class GeocodingController {
    constructor(private readonly geocodingService: GeocodingService) {}

    @Get('search')
    @ApiOperation({ summary: 'Адреса → точки на карті (до 5 варіантів; type=city — до 8 міст)' })
    @ApiResponse({ status: 200, description: 'Список { address, latitude, longitude, street, city, district, countryCode, … }' })
    @ApiResponse({ status: 400, description: 'Запит коротший за 2 символи або невірні параметри' })
    @ApiResponse({ status: 503, description: 'Геокодер недоступний' })
    search(@Query() query: GeocodeSearchQueryDto) {
        return this.geocodingService.search(query.q, {
            type: query.type,
            countries: query.countries?.split(','),
        });
    }

    @Get('reverse')
    @ApiOperation({ summary: 'Точка на карті → адреса' })
    @ApiResponse({ status: 200, description: '{ address, latitude, longitude, street, city, district, countryCode, … }' })
    @ApiResponse({ status: 404, description: 'Адресу не знайдено' })
    @ApiResponse({ status: 503, description: 'Геокодер недоступний' })
    reverse(@Query() query: ReverseGeocodeQueryDto) {
        return this.geocodingService.reverse(query.lat, query.lng);
    }
}
