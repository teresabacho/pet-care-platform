import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { PositionSource } from '@pet-care/shared';
import { Device } from './device.entity';

/**
 * Raw research positions per device, kept apart from booking tracking (TrackPoint).
 * (device_id, fix_time) is unique: re-importing the same walk from a file and from the
 * Traccar API never duplicates, and the MT710 repeat of the last fix after a downlink
 * command collapses into one row. Inserted only via raw SQL (see DevicePositionsRepository).
 */
@Entity('device_positions')
@Index('uq_device_positions_device_fix_time', ['deviceId', 'fixTime'], { unique: true })
export class DevicePosition {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => Device, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'device_id' })
    device: Device;

    @Column({ name: 'device_id' })
    deviceId: string;

    @Column({ name: 'fix_time', type: 'timestamptz' })
    fixTime: Date;

    @Column({ name: 'device_time', type: 'timestamptz', nullable: true })
    deviceTime: Date | null;

    @Column({ name: 'server_time', type: 'timestamptz', nullable: true })
    serverTime: Date | null;

    // geography(Point, 4326), built with ST_MakePoint(lng, lat) — longitude first.
    @Column({ type: 'geography', spatialFeatureType: 'Point', srid: 4326, select: false })
    geog: string;

    @Column({ type: 'boolean', default: true })
    valid: boolean;

    // Speed as reported by Traccar, in knots (1 kn = 1.852 km/h).
    @Column({ name: 'speed_knots', type: 'float', nullable: true })
    speedKnots: number | null;

    @Column({ type: 'float', nullable: true })
    course: number | null;

    @Column({ type: 'float', nullable: true })
    altitude: number | null;

    // Horizontal accuracy in meters (iOS reports it; MT710 sends 0 = unknown).
    @Column({ type: 'float', nullable: true })
    accuracy: number | null;

    @Column({ name: 'battery_voltage', type: 'float', nullable: true })
    batteryVoltage: number | null;

    @Column({ name: 'battery_level', type: 'float', nullable: true })
    batteryLevel: number | null;

    @Column({ type: 'varchar', length: 64, nullable: true })
    alarm: string | null;

    @Column({ type: 'boolean', nullable: true })
    motion: boolean | null;

    @Column({ type: 'varchar', length: 16 })
    source: PositionSource;

    // Traccar position id, for tracing a row back to the source.
    @Column({ name: 'source_position_id', type: 'bigint', nullable: true })
    sourcePositionId: string | null;

    @CreateDateColumn({ name: 'imported_at', type: 'timestamptz' })
    importedAt: Date;
}
