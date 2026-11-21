import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { DeviceCommandStatus, DeviceCommandType } from '@pet-care/shared';
import { Device } from './device.entity';

/**
 * A command for a device, queued until the device connects (MT710 in sleep mode connects only
 * periodically), then written to its open connection — like Traccar with "No Queue" off.
 */
@Entity('device_commands')
@Index(['deviceId', 'status', 'createdAt'])
export class DeviceCommand {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => Device, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'device_id' })
    device: Device;

    @Column({ name: 'device_id' })
    deviceId: string;

    @Column({ type: 'varchar', length: 16 })
    type: DeviceCommandType;

    // Exact text written to the device (e.g. "MODE,1,10"). Contains no credentials.
    @Column({ type: 'varchar', length: 200 })
    text: string;

    @Column({ type: 'varchar', length: 16, default: DeviceCommandStatus.PENDING })
    status: DeviceCommandStatus;

    // Who asked for it (null = CLI on the server).
    @Column({ name: 'requested_by', type: 'uuid', nullable: true })
    requestedBy: string | null;

    // OI-192: set when the command was sent automatically by «Почати / Завершити прогулянку»
    // for this walk segment (null = sent by hand from the device page or the CLI).
    @Index()
    @Column({ name: 'walk_segment_id', type: 'uuid', nullable: true })
    walkSegmentId: string | null;

    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
    createdAt: Date;

    @Column({ name: 'sent_at', type: 'timestamptz', nullable: true })
    sentAt: Date | null;

    // OI-196: writes to the device so far (0 = not sent yet, or a row from before resending existed).
    @Column({ type: 'int', default: 0 })
    attempts: number;

    @Column({ name: 'acknowledged_at', type: 'timestamptz', nullable: true })
    acknowledgedAt: Date | null;

    @Column({ name: 'failed_at', type: 'timestamptz', nullable: true })
    failedAt: Date | null;

    @Column({ type: 'varchar', length: 200, nullable: true })
    error: string | null;
}
