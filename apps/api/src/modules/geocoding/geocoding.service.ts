import { Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { COUNTRY_NOMINATIM_CODES } from '@pet-care/shared';
import { GEOCODER, GeocodeResult, Geocoder } from './geocoder';

const SEARCH_LIMIT = 5;
const CITY_SEARCH_LIMIT = 8;
/** Only the platform's countries may be passed to Nominatim. */
const ALLOWED_COUNTRY_CODES = new Set<string>(Object.values(COUNTRY_NOMINATIM_CODES));

export type GeocodeSearchType = 'address' | 'city';

export interface GeocodeSearchParams {
    /** 'city' → settlements only (city picker); default 'address'. */
    type?: GeocodeSearchType;
    /** Lower-case ISO codes; unknown codes are dropped, none left → configured default. */
    countries?: string[];
}

@Injectable()
export class GeocodingService {
    private readonly logger = new Logger(GeocodingService.name);

    constructor(@Inject(GEOCODER) private readonly geocoder: Geocoder) {}

    async search(query: string, params: GeocodeSearchParams = {}): Promise<GeocodeResult[]> {
        const citiesOnly = params.type === 'city';
        const countryCodes = (params.countries ?? [])
            .map((c) => c.trim().toLowerCase())
            .filter((c) => ALLOWED_COUNTRY_CODES.has(c));
        try {
            const results = await this.geocoder.search(query.trim(), {
                limit: citiesOnly ? CITY_SEARCH_LIMIT : SEARCH_LIMIT,
                countryCodes,
                citiesOnly,
            });
            // Nominatim often returns several objects (building, shop, entrance) with the same
            // short address — show each address (or city) once, the best-ranked one wins.
            const key = (r: GeocodeResult) =>
                citiesOnly && r.city ? `${r.city}|${r.countryCode ?? ''}` : r.address;
            const seen = new Set<string>();
            return results.filter((r) => !seen.has(key(r)) && seen.add(key(r)));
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
