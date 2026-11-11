/**
 * Dev-only backfill: gives every non-BOARDING booking without a location a SYNTHETIC point in Lviv,
 * so the reachability check can use old dev bookings too (new bookings always carry a point).
 *
 * Why synthetic and not geocoded: owners' profile addresses are personal data and must not be sent
 * to a public geocoder; dev bookings are test data anyway. The point is deterministic per booking
 * (same id → same point), so re-running gives the same result. Idempotent: only rows with NULLs.
 *
 *   pnpm --filter api backfill:booking-locations            # apply
 *   pnpm --filter api backfill:booking-locations --dry-run  # only print what would change
 *
 * Writes to the database from DB_NAME (the dev database). Never run it against real data.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createHash } from 'crypto';
import { DataSource } from 'typeorm';
import { ServiceType } from '@pet-care/shared';
import { AppModule } from '../app.module';
import { LVIV_RESIDENTIAL_AREAS } from '../modules/routing/lviv-areas';

const logger = new Logger('BackfillBookingLocations');

/** Deterministic point inside one of the residential areas, chosen by the booking id. */
export function syntheticPointFor(bookingId: string): { lat: number; lng: number; address: string } {
    const hash = createHash('sha256').update(bookingId).digest();
    const area = LVIV_RESIDENTIAL_AREAS[hash[0] % LVIV_RESIDENTIAL_AREAS.length];
    const distance = (hash.readUInt16BE(1) / 0xffff) * area.radius;
    const bearing = (hash.readUInt16BE(3) / 0xffff) * 2 * Math.PI;
    const metresPerDegLat = 111_320;
    const metresPerDegLng = 111_320 * Math.cos((area.center.lat * Math.PI) / 180);
    return {
        lat: Number((area.center.lat + (distance * Math.cos(bearing)) / metresPerDegLat).toFixed(6)),
        lng: Number((area.center.lng + (distance * Math.sin(bearing)) / metresPerDegLng).toFixed(6)),
        address: `Синтетична точка: район ${area.name}, Львів`,
    };
}

async function bootstrap(): Promise<void> {
    const dryRun = process.argv.includes('--dry-run');
    const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn', 'log'] });
    const ds = app.get(DataSource);

    const rows = await ds.query<{ id: string }[]>(
        `SELECT id FROM bookings
         WHERE service_type <> $1 AND (location_latitude IS NULL OR location_longitude IS NULL)
         ORDER BY created_at`,
        [ServiceType.BOARDING],
    );
    logger.log(`${rows.length} booking(s) without a location${dryRun ? ' (dry run)' : ''}`);

    for (const { id } of rows) {
        const p = syntheticPointFor(id);
        logger.log(`${id} → ${p.lat}, ${p.lng} (${p.address})`);
        if (!dryRun) {
            await ds.query(
                `UPDATE bookings SET location_latitude = $2, location_longitude = $3,
                        location_address = COALESCE(location_address, $4)
                 WHERE id = $1 AND (location_latitude IS NULL OR location_longitude IS NULL)`,
                [id, p.lat, p.lng, p.address],
            );
        }
    }

    await app.close();
}

if (require.main === module) {
    bootstrap().catch((error: unknown) => {
        logger.error(error instanceof Error ? error.stack : String(error));
        process.exit(1);
    });
}
