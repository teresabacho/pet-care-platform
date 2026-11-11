import { syntheticPointFor } from './backfill-booking-locations';

describe('syntheticPointFor', () => {
    it('is deterministic and lands inside Lviv', () => {
        const id = '0b7f5c1e-6a0f-4d7e-9a35-1f2b3c4d5e6f';
        const a = syntheticPointFor(id);
        expect(syntheticPointFor(id)).toEqual(a);
        expect(a.lat).toBeGreaterThan(49.75);
        expect(a.lat).toBeLessThan(49.9);
        expect(a.lng).toBeGreaterThan(23.9);
        expect(a.lng).toBeLessThan(24.15);
        expect(a.address).toMatch(/^Синтетична точка: район .+, Львів$/);
    });
});
