import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Device } from './device.entity';

/**
 * "Grant support access for N hours": while active, platform staff may read the device's
 * coordinates (every read is written to device_access_logs). Expires on its own at expires_at;
 * the owner can revoke it earlier. Only a grant given by the device's current owner counts.
 */
@Entity('device_support_grants')
@Index(['deviceId', 'expiresAt'])
export class DeviceSupportGrant {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => Device, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'device_id' })
    device: Device;

    @Column({ name: 'device_id', type: 'uuid' })
    deviceId: string;

    @Column({ name: 'granted_by', type: 'uuid' })
    grantedBy: string;

    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
    createdAt: Date;

    @Column({ name: 'expires_at', type: 'timestamptz' })
    expiresAt: Date;

    @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
    revokedAt: Date | null;
}
