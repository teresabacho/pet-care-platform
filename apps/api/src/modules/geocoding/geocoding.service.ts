import { Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { GEOCODER, GeocodeResult, Geocoder } from './geocoder';

const SEARCH_LIMIT = 5;

@Injectable()
export class GeocodingService {
    private readonly logger = new Logger(GeocodingService.name);

    constructor(@Inject(GEOCODER) private readonly geocoder: Geocoder) {}

    async search(query: string): Promise<GeocodeResult[]> {
        try {
            const results = await this.geocoder.search(query.trim(), SEARCH_LIMIT);
            // Nominatim often returns several objects (building, shop, entrance) with the same
            // short address — show each address once, the best-ranked one wins.
            const seen = new Set<string>();
            return results.filter((r) => !seen.has(r.address) && seen.add(r.address));
        } catch (error) {
            throw this.unavailable(error);
        }
    }

    async reverse(latitude: number, longitude: number): Promise<GeocodeResult> {
        let result: GeocodeResult | null;
        try {
            result = await this.geocoder.reverse(latitude, longitude);
        } catch (error) {
            throw this.unavailable(error);
        }
        if (!result) throw new NotFoundException('За цією точкою адресу не знайдено');
        return result;
    }

    private unavailable(error: unknown): ServiceUnavailableException {
        this.logger.warn(`Geocoder failed: ${error instanceof Error ? error.message : String(error)}`);
        return new ServiceUnavailableException(
            'Сервіс пошуку адрес тимчасово недоступний. Спробуйте ще раз або оберіть точку на карті.',
        );
    }
}
