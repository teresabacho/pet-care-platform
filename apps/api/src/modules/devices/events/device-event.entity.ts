import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { DeviceEventType } from '@pet-care/shared';
import { Device } from '../entities/device.entity';

/**
 * A device condition with a start and an end ([L]; reused by [M] for "phone silent during a walk"):
 * offline, low battery, long without a GPS fix, caretaker phone silent during an active walk.
 * At most one open event (resolved_at IS NULL) per device and type. No coordinates here —
 * `details` holds small numbers only (battery %, minutes).
 * Who may see an event is decided by the device access rules, read state is per user
 * (DeviceEventRead), so the same events can feed the admin panel and the owner / caretaker UI.
 */
@Entity('device_events')
@Index('uq_device_events_open', ['deviceId', 'type'], { unique: true, where: 'resolved_at IS NULL' })
@Index(['startedAt'])
export class DeviceEvent {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => Device, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'device_id' })
    device: Device;

    @Column({ name: 'device_id', type: 'uuid' })
    deviceId: string;

    @Column({ type: 'varchar', length: 40 })
    type: DeviceEventType;

    @Column({ name: 'started_at', type: 'timestamptz' })
    startedAt: Date;

    @Column({ name: 'resolved_at', type: 'timestamptz', nullable: true })
    resolvedAt: Date | null;

    // PHONE_SILENT_DURING_WALK: the booking of the walk.
    @Column({ name: 'booking_id', type: 'uuid', nullable: true })
    bookingId: string | null;

    @Column({ type: 'jsonb', default: {} })
    details: Record<string, number | string | null>;

    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
    createdAt: Date;
}
