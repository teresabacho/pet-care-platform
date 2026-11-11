import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GEOCODER, NominatimGeocoder } from './geocoder';
import { GeocodingController } from './geocoding.controller';
import { GeocodingService } from './geocoding.service';

@Module({
    controllers: [GeocodingController],
    providers: [
        GeocodingService,
        { provide: GEOCODER, inject: [ConfigService], useFactory: (config: ConfigService) => new NominatimGeocoder(config) },
    ],
    exports: [GeocodingService],
})
export class GeocodingModule {}
