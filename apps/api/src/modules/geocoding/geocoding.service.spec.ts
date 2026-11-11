import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { GeocodeResult, GeocodeSearchOptions, Geocoder } from './geocoder';
import { GeocodingService } from './geocoding.service';

describe('GeocodingService', () => {
    const p = (address: string, latitude: number, city: string | null = 'Львів', countryCode = 'UA'): GeocodeResult => ({
        address,
        latitude,
        longitude: 24,
        displayName: address,
        street: null,
        city,
        district: null,
        state: null,
        countryCode,
    });

    it('returns each address once, keeping the best-ranked point', async () => {
        const geocoder: Geocoder = {
            search: async () => [p('площа Ринок, 1, Львів', 1), p('площа Ринок, 1, Львів', 2), p('площа Ринок, 2, Львів', 3)],
            reverse: async () => null,
        };
        const result = await new GeocodingService(geocoder).search(' площа Ринок ');
        expect(result).toEqual([p('площа Ринок, 1, Львів', 1), p('площа Ринок, 2, Львів', 3)]);
    });

    it('city search: one row per city, only the platform countries go to the geocoder', async () => {
        let seen: GeocodeSearchOptions | null = null;
        const geocoder: Geocoder = {
            search: async (_q, options) => {
                seen = options;
                return [p('Львів', 1), p('Львівська міська громада', 2, 'Львів'), p('Lwówek', 3, 'Lwówek', 'PL')];
            },
            reverse: async () => null,
        };
        const result = await new GeocodingService(geocoder).search('Льв', { type: 'city', countries: ['UA', 'pl', 'us'] });
        expect(result.map((r) => r.latitude)).toEqual([1, 3]);
        expect(seen).toEqual({ limit: 8, countryCodes: ['ua', 'pl'], citiesOnly: true });
    });

    it('maps geocoder failures to 503 and an empty reverse to 404', async () => {
        const geocoder: Geocoder = {
            search: async () => {
                throw new Error('down');
            },
            reverse: async () => null,
        };
        const service = new GeocodingService(geocoder);
        await expect(service.search('abc')).rejects.toBeInstanceOf(ServiceUnavailableException);
        await expect(service.reverse(1, 2)).rejects.toBeInstanceOf(NotFoundException);
    });
});
