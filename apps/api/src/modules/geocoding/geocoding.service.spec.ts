import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Geocoder } from './geocoder';
import { GeocodingService } from './geocoding.service';

describe('GeocodingService', () => {
    const p = (address: string, latitude: number) => ({ address, latitude, longitude: 24 });

    it('returns each address once, keeping the best-ranked point', async () => {
        const geocoder: Geocoder = {
            search: async () => [p('площа Ринок, 1, Львів', 1), p('площа Ринок, 1, Львів', 2), p('площа Ринок, 2, Львів', 3)],
            reverse: async () => null,
        };
        const result = await new GeocodingService(geocoder).search(' площа Ринок ');
        expect(result).toEqual([p('площа Ринок, 1, Львів', 1), p('площа Ринок, 2, Львів', 3)]);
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
