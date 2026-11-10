import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { ToiletEventSource } from '@pet-care/shared';
import { Device } from './device.entity';
import { TrackingSession } from '../../tracking/entities/tracking-session.entity';
import { User } from '../../auth/entities/user.entity';

/**
 * Ground truth for the stop-detection study: when (and where) the dog relieved itself.
 * Linked to a device (hand-written notes imported against its raw track) or to a
 * tracking session (button pressed by the caretaker during a walk).
 */
@Entity('toilet_events')
@Index('uq_toilet_events_device_time', ['deviceId', 'occurredAt'], {
    unique: true,
    where: '"device_id" IS NOT NULL',
})
export class ToiletEvent {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => Device, { onDelete: 'CASCADE', nullable: true })
    @JoinColumn({ name: 'device_id' })
    device: Device | null;

    @Column({ name: 'device_id', type: 'uuid', nullable: true })
    deviceId: string | null;

    @ManyToOne(() => TrackingSession, { onDelete: 'CASCADE', nullable: true })
    @JoinColumn({ name: 'session_id' })
    session: TrackingSession | null;

    @Column({ name: 'session_id', type: 'uuid', nullable: true })
    sessionId: string | null;

    @Column({ name: 'occurred_at', type: 'timestamptz' })
    occurredAt: Date;

    // geography(Point, 4326); NULL when no position could be matched.
    @Column({ type: 'geography', spatialFeatureType: 'Point', srid: 4326, nullable: true, select: false })
    geog: string | null;

    @Column({ type: 'text', nullable: true })
    note: string | null;

    @Column({ type: 'varchar', length: 16 })
    source: ToiletEventSource;

    // For imported events: seconds between the noted time and the matched position.
    @Column({ name: 'match_delta_seconds', type: 'int', nullable: true })
    matchDeltaSeconds: number | null;

    @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
    @JoinColumn({ name: 'created_by_id' })
    createdBy: User | null;

    @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
    createdById: string | null;

    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
    createdAt: Date;
}
