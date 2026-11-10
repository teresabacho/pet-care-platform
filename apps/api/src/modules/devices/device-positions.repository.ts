import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { PositionSource } from '@pet-care/shared';
import { RawPosition } from './import/raw-position';

const COLUMNS = 17;
const CHUNK = 500;

/** Raw SQL access to `device_positions` (the geography column is built in SQL). */
@Injectable()
export class DevicePositionsRepository {
    constructor(private readonly dataSource: DataSource) {}

    /**
     * Idempotent bulk insert: rows whose (device_id, fix_time) already exist are skipped.
     * Returns how many rows were actually inserted.
     */
    async insertMany(deviceId: string, source: PositionSource, positions: RawPosition[]): Promise<number> {
        let inserted = 0;
        for (let i = 0; i < positions.length; i += CHUNK) {
            const chunk = positions.slice(i, i + CHUNK);
            const params: unknown[] = [];
            const tuples = chunk.map((p, j) => {
                const b = j * COLUMNS;
                params.push(
                    deviceId,
                    p.fixTime,
                    p.deviceTime,
                    p.serverTime,
                    p.longitude,
                    p.latitude,
                    p.valid,
                    p.speedKnots,
                    p.course,
                    p.altitude,
                    p.accuracy,
                    p.batteryVoltage,
                    p.batteryLevel,
                    p.alarm,
                    p.motion,
                    source,
                    p.sourcePositionId,
                );
                const n = (k: number): string => `$${b + k}`;
                // ST_MakePoint(longitude, latitude) — longitude first.
                const geog = `ST_SetSRID(ST_MakePoint(${n(5)}, ${n(6)}), 4326)::geography`;
                const rest = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17].map(n).join(', ');
                return `(${n(1)}, ${n(2)}, ${n(3)}, ${n(4)}, ${geog}, ${rest})`;
            });
            const rows: unknown[] = await this.dataSource.query(
                `INSERT INTO device_positions
                    (device_id, fix_time, device_time, server_time, geog, valid, speed_knots, course, altitude,
                     accuracy, battery_voltage, battery_level, alarm, motion, source, source_position_id)
                 VALUES ${tuples.join(', ')}
                 ON CONFLICT (device_id, fix_time) DO NOTHING
                 RETURNING id`,
                params,
            );
            inserted += rows.length;
        }
        return inserted;
    }

    async countForDevice(deviceId: string): Promise<number> {
        const [row] = (await this.dataSource.query(
            'SELECT COUNT(*)::int AS n FROM device_positions WHERE device_id = $1',
            [deviceId],
        )) as Array<{ n: number }>;
        return row.n;
    }

    /** Most recent fix time, used as the default start of the next API import. */
    async latestFixTime(deviceId: string): Promise<Date | null> {
        const [row] = (await this.dataSource.query(
            'SELECT MAX(fix_time) AS t FROM device_positions WHERE device_id = $1',
            [deviceId],
        )) as Array<{ t: Date | null }>;
        return row.t;
    }
}
