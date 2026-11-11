import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { DeviceAccessLogAction } from '@pet-care/shared';
import { Device } from './device.entity';
import { User } from '../../auth/entities/user.entity';

/** Audit: one read of coordinates by platform staff under an owner grant. No coordinates here. */
@Entity('device_access_logs')
@Index(['deviceId', 'createdAt'])
export class DeviceAccessLog {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => Device, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'device_id' })
    device: Device;

    @Column({ name: 'device_id', type: 'uuid' })
    deviceId: string;

    @Column({ name: 'grant_id', type: 'uuid', nullable: true })
    grantId: string | null;

    // Kept when the staff account is deleted, so the owner still sees that a read happened.
    @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
    @JoinColumn({ name: 'actor_user_id' })
    actor: User | null;

    @Column({ name: 'actor_user_id', type: 'uuid', nullable: true })
    actorUserId: string | null;

    @Column({ type: 'varchar', length: 32 })
    action: DeviceAccessLogAction;

    @Column({ name: 'range_from', type: 'timestamptz', nullable: true })
    rangeFrom: Date | null;

    @Column({ name: 'range_to', type: 'timestamptz', nullable: true })
    rangeTo: Date | null;

    @Column({ type: 'int', default: 0 })
    points: number;

    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
    createdAt: Date;
}
